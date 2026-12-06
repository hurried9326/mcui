package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/netutil"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type SingboxConfigService struct {
	db        *gorm.DB
	reconcile *ReconcileService
}

func NewSingboxConfigService(db *gorm.DB, reconcile *ReconcileService) *SingboxConfigService {
	return &SingboxConfigService{db: db, reconcile: reconcile}
}

type SingboxConfigInput struct {
	Endpoints json.RawMessage `json:"endpoints"`
	Outbounds json.RawMessage `json:"outbounds"`
	Route     json.RawMessage `json:"route"`
	DNS       json.RawMessage `json:"dns"`
	RuleSet   json.RawMessage `json:"ruleSet"`
}

type SingboxConfigView struct {
	NodeID     uint            `json:"nodeId"`
	NodeName   string          `json:"nodeName"`
	IsDefault  bool            `json:"isDefault"`
	Endpoints  json.RawMessage `json:"endpoints"`
	Outbounds  json.RawMessage `json:"outbounds"`
	Route      json.RawMessage `json:"route"`
	DNS        json.RawMessage `json:"dns"`
	RuleSet    json.RawMessage `json:"ruleSet"`
	UpdatedAt  int64           `json:"updatedAt,omitempty"`
	SyncStatus string          `json:"syncStatus,omitempty"`
	SyncErrors []string        `json:"syncErrors,omitempty"`
}

func defaultSingboxConfig() SingboxConfigInput {
	return SingboxConfigInput{
		Endpoints: json.RawMessage(`[]`),
		Outbounds: json.RawMessage(`[{"type":"direct","tag":"direct"},{"type":"block","tag":"block"}]`),
		Route:     json.RawMessage(`{"rules":[{"action":"sniff"},{"protocol":["bittorrent"],"action":"reject"},{"ip_is_private":true,"action":"reject"}],"final":"direct"}`),
		DNS:       json.RawMessage(`{"servers":[{"type":"local","tag":"local"}],"final":"local"}`),
		RuleSet:   json.RawMessage(`[]`),
	}
}

func (s *SingboxConfigService) GetNodeConfig(nodeID uint) (*SingboxConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}
	var stored model.NodeSingboxConfig
	err := s.db.Where("node_id = ?", nodeID).First(&stored).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		cfg := defaultSingboxConfig()
		return &SingboxConfigView{NodeID: node.ID, NodeName: node.Name, IsDefault: true, Endpoints: cfg.Endpoints, Outbounds: cfg.Outbounds, Route: cfg.Route, DNS: cfg.DNS, RuleSet: cfg.RuleSet}, nil
	}
	if err != nil {
		return nil, err
	}
	return &SingboxConfigView{
		NodeID: node.ID, NodeName: node.Name, Endpoints: rawOrNil(stored.Endpoints), Outbounds: json.RawMessage(stored.Outbounds),
		Route: json.RawMessage(stored.Route), DNS: rawOrNil(stored.DNS), RuleSet: rawOrNil(stored.RuleSet), UpdatedAt: stored.UpdatedAt,
	}, nil
}

func (s *SingboxConfigService) UpdateNodeConfig(ctx context.Context, nodeID uint, in SingboxConfigInput) (*SingboxConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}
	normalized, err := validateSingboxConfig(in)
	if err != nil {
		return nil, err
	}
	record := model.NodeSingboxConfig{NodeID: nodeID, Endpoints: normalized.Endpoints, Outbounds: normalized.Outbounds, Route: normalized.Route, DNS: normalized.DNS, RuleSet: normalized.RuleSet}
	if err := s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "node_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"endpoints", "outbounds", "route", "dns", "rule_set", "updated_at"}),
	}).Create(&record).Error; err != nil {
		return nil, err
	}
	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{nodeID})
	return &SingboxConfigView{
		NodeID: node.ID, NodeName: node.Name, Endpoints: json.RawMessage(normalized.Endpoints), Outbounds: json.RawMessage(normalized.Outbounds),
		Route: json.RawMessage(normalized.Route), DNS: json.RawMessage(normalized.DNS), RuleSet: json.RawMessage(normalized.RuleSet),
		UpdatedAt: record.UpdatedAt, SyncStatus: syncResult.SyncStatus, SyncErrors: syncResult.SyncErrors,
	}, nil
}

func (s *SingboxConfigService) ResetNodeConfig(ctx context.Context, nodeID uint) (*SingboxConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}
	if err := s.db.Where("node_id = ?", nodeID).Delete(&model.NodeSingboxConfig{}).Error; err != nil {
		return nil, err
	}
	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{nodeID})
	cfg := defaultSingboxConfig()
	return &SingboxConfigView{
		NodeID: node.ID, NodeName: node.Name, IsDefault: true,
		Endpoints: cfg.Endpoints, Outbounds: cfg.Outbounds, Route: cfg.Route, DNS: cfg.DNS, RuleSet: cfg.RuleSet,
		SyncStatus: syncResult.SyncStatus, SyncErrors: syncResult.SyncErrors,
	}, nil
}

type normalizedSingboxConfig struct {
	Endpoints string
	Outbounds string
	Route     string
	DNS       string
	RuleSet   string
}

func validateSingboxConfig(in SingboxConfigInput) (normalizedSingboxConfig, error) {
	defaults := defaultSingboxConfig()
	if len(in.Outbounds) == 0 {
		in.Outbounds = defaults.Outbounds
	}
	if len(in.Endpoints) == 0 {
		in.Endpoints = defaults.Endpoints
	}
	if len(in.Route) == 0 {
		in.Route = defaults.Route
	}
	if len(in.DNS) == 0 {
		in.DNS = defaults.DNS
	}
	if len(in.RuleSet) == 0 {
		in.RuleSet = defaults.RuleSet
	}
	var outbounds []map[string]any
	if err := json.Unmarshal(in.Outbounds, &outbounds); err != nil || outbounds == nil {
		return normalizedSingboxConfig{}, errors.New("outbounds must be a JSON array")
	}
	if len(outbounds) == 0 {
		return normalizedSingboxConfig{}, errors.New("at least one sing-box outbound is required")
	}
	var endpoints []map[string]any
	if err := json.Unmarshal(in.Endpoints, &endpoints); err != nil || endpoints == nil {
		return normalizedSingboxConfig{}, errors.New("endpoints must be a JSON array")
	}
	tags := make(map[string]struct{}, len(outbounds))
	for i, endpoint := range endpoints {
		tag, _ := endpoint["tag"].(string)
		typ, _ := endpoint["type"].(string)
		if strings.TrimSpace(tag) == "" || strings.TrimSpace(typ) == "" {
			return normalizedSingboxConfig{}, fmt.Errorf("endpoint[%d] requires tag and type", i)
		}
		if _, exists := tags[tag]; exists {
			return normalizedSingboxConfig{}, fmt.Errorf("duplicate endpoint or outbound tag %q", tag)
		}
		tags[tag] = struct{}{}
	}
	for i, outbound := range outbounds {
		tag, _ := outbound["tag"].(string)
		typ, _ := outbound["type"].(string)
		if strings.TrimSpace(tag) == "" || strings.TrimSpace(typ) == "" {
			return normalizedSingboxConfig{}, fmt.Errorf("outbound[%d] requires tag and type", i)
		}
		if _, exists := tags[tag]; exists {
			return normalizedSingboxConfig{}, fmt.Errorf("duplicate outbound tag %q", tag)
		}
		tags[tag] = struct{}{}
	}
	var route map[string]any
	if err := json.Unmarshal(in.Route, &route); err != nil || route == nil {
		return normalizedSingboxConfig{}, errors.New("route must be a JSON object")
	}
	if _, exists := route["rule_set"]; exists {
		return normalizedSingboxConfig{}, errors.New("manage rule_set in the separate rule set field")
	}
	var dns map[string]any
	if err := json.Unmarshal(in.DNS, &dns); err != nil || dns == nil {
		return normalizedSingboxConfig{}, errors.New("dns must be a JSON object")
	}
	var ruleSets []map[string]any
	if err := json.Unmarshal(in.RuleSet, &ruleSets); err != nil || ruleSets == nil {
		return normalizedSingboxConfig{}, errors.New("rule set must be a JSON array")
	}
	ruleTags := make(map[string]struct{}, len(ruleSets))
	for i, ruleSet := range ruleSets {
		tag, _ := ruleSet["tag"].(string)
		typ, _ := ruleSet["type"].(string)
		if strings.TrimSpace(tag) == "" || (typ != "local" && typ != "remote") {
			return normalizedSingboxConfig{}, fmt.Errorf("rule_set[%d] requires a tag and type local or remote", i)
		}
		if _, exists := ruleTags[tag]; exists {
			return normalizedSingboxConfig{}, fmt.Errorf("duplicate rule set tag %q", tag)
		}
		if err := netutil.ValidateSingboxRuleSet(ruleSet); err != nil {
			return normalizedSingboxConfig{}, fmt.Errorf("rule_set[%d]: %w", i, err)
		}
		ruleTags[tag] = struct{}{}
	}
	return normalizedSingboxConfig{
		Endpoints: string(in.Endpoints), Outbounds: string(in.Outbounds), Route: string(in.Route), DNS: string(in.DNS), RuleSet: string(in.RuleSet),
	}, nil
}
