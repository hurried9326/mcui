package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/hurried9326/mcui/internal/master/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const reservedXrayAPITag = "mcui-api"

type XrayConfigService struct {
	db        *gorm.DB
	reconcile *ReconcileService
}

func NewXrayConfigService(gdb *gorm.DB, reconcile *ReconcileService) *XrayConfigService {
	return &XrayConfigService{db: gdb, reconcile: reconcile}
}

type NodeXrayConfigInput struct {
	Outbounds json.RawMessage `json:"outbounds"`
	Routing   json.RawMessage `json:"routing"`
}

type NodeXrayConfigView struct {
	NodeID     uint            `json:"nodeId"`
	NodeName   string          `json:"nodeName"`
	IsDefault  bool            `json:"isDefault"`
	Outbounds  json.RawMessage `json:"outbounds"`
	Routing    json.RawMessage `json:"routing"`
	UpdatedAt  int64           `json:"updatedAt,omitempty"`
	SyncStatus string          `json:"syncStatus,omitempty"`
	SyncErrors []string        `json:"syncErrors,omitempty"`
}

func defaultXrayOutbounds() []map[string]any {
	return []map[string]any{
		{
			"tag":      "direct",
			"protocol": "freedom",
			"settings": map[string]any{},
		},
		{
			"tag":      "blocked",
			"protocol": "blackhole",
			"settings": map[string]any{},
		},
	}
}

func defaultXrayRouting() map[string]any {
	return map[string]any{
		"domainStrategy": "AsIs",
		"rules": []map[string]any{
			{
				"type":        "field",
				"ip":          []string{"geoip:private"},
				"outboundTag": "blocked",
			},
		},
	}
}

func defaultXrayConfigRaw() (json.RawMessage, json.RawMessage) {
	ob, _ := json.Marshal(defaultXrayOutbounds())
	rt, _ := json.Marshal(defaultXrayRouting())
	return ob, rt
}

func (s *XrayConfigService) GetNodeConfig(nodeID uint) (*NodeXrayConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}

	var stored model.NodeXrayConfig
	err := s.db.Where("node_id = ?", nodeID).First(&stored).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		ob, rt := defaultXrayConfigRaw()
		return &NodeXrayConfigView{
			NodeID:    node.ID,
			NodeName:  node.Name,
			IsDefault: true,
			Outbounds: ob,
			Routing:   rt,
		}, nil
	}
	if err != nil {
		return nil, err
	}
	return &NodeXrayConfigView{
		NodeID:    node.ID,
		NodeName:  node.Name,
		IsDefault: false,
		Outbounds: json.RawMessage(stored.Outbounds),
		Routing:   json.RawMessage(stored.Routing),
		UpdatedAt: stored.UpdatedAt,
	}, nil
}

func (s *XrayConfigService) UpdateNodeConfig(ctx context.Context, nodeID uint, in NodeXrayConfigInput) (*NodeXrayConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}

	obJSON, rtJSON, err := ValidateXrayConfig(in.Outbounds, in.Routing)
	if err != nil {
		return nil, err
	}

	rec := model.NodeXrayConfig{
		NodeID:    nodeID,
		Outbounds: obJSON,
		Routing:   rtJSON,
	}
	if err := s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "node_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"outbounds", "routing", "updated_at"}),
	}).Create(&rec).Error; err != nil {
		return nil, err
	}

	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{nodeID})
	return &NodeXrayConfigView{
		NodeID:     node.ID,
		NodeName:   node.Name,
		IsDefault:  false,
		Outbounds:  json.RawMessage(obJSON),
		Routing:    json.RawMessage(rtJSON),
		UpdatedAt:  rec.UpdatedAt,
		SyncStatus: syncResult.SyncStatus,
		SyncErrors: syncResult.SyncErrors,
	}, nil
}

func (s *XrayConfigService) ResetNodeConfig(ctx context.Context, nodeID uint) (*NodeXrayConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}
	if err := s.db.Where("node_id = ?", nodeID).Delete(&model.NodeXrayConfig{}).Error; err != nil {
		return nil, err
	}
	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{nodeID})
	ob, rt := defaultXrayConfigRaw()
	return &NodeXrayConfigView{
		NodeID:     node.ID,
		NodeName:   node.Name,
		IsDefault:  true,
		Outbounds:  ob,
		Routing:    rt,
		SyncStatus: syncResult.SyncStatus,
		SyncErrors: syncResult.SyncErrors,
	}, nil
}

// ValidateXrayConfig validates user-supplied Xray outbounds and routing JSON,
// returning normalized JSON strings ready for persistence and Agent dispatch.
func ValidateXrayConfig(outboundsRaw, routingRaw json.RawMessage) (string, string, error) {
	trimmedOB := strings.TrimSpace(string(outboundsRaw))
	if trimmedOB == "" || trimmedOB == "null" {
		return "", "", errors.New("outbounds must be a non-empty JSON array")
	}

	var outbounds []map[string]any
	if err := json.Unmarshal([]byte(trimmedOB), &outbounds); err != nil {
		return "", "", fmt.Errorf("invalid outbounds JSON: %w", err)
	}
	if len(outbounds) == 0 {
		return "", "", errors.New("at least one outbound is required")
	}

	outboundTags := make(map[string]struct{}, len(outbounds))
	dialerRefs := make(map[string]string)
	for i, ob := range outbounds {
		if ob == nil {
			return "", "", fmt.Errorf("outbound[%d] must be a JSON object", i)
		}
		tag, _ := ob["tag"].(string)
		tag = strings.TrimSpace(tag)
		if tag == "" {
			return "", "", fmt.Errorf("outbound[%d] tag is required", i)
		}
		if tag == reservedXrayAPITag {
			return "", "", fmt.Errorf("outbound tag %q is reserved", reservedXrayAPITag)
		}
		if _, exists := outboundTags[tag]; exists {
			return "", "", fmt.Errorf("duplicate outbound tag %q", tag)
		}
		ob["tag"] = tag
		outboundTags[tag] = struct{}{}

		protocol, _ := ob["protocol"].(string)
		protocol = strings.TrimSpace(protocol)
		if protocol == "" {
			return "", "", fmt.Errorf("outbound %q protocol is required", tag)
		}
		ob["protocol"] = protocol

		if stream, ok := ob["streamSettings"].(map[string]any); ok {
			if sockopt, ok := stream["sockopt"].(map[string]any); ok {
				if dp, ok := sockopt["dialerProxy"].(string); ok && strings.TrimSpace(dp) != "" {
					dialerRefs[tag] = strings.TrimSpace(dp)
				}
			}
		}
	}
	for tag, dp := range dialerRefs {
		if dp == tag {
			return "", "", fmt.Errorf("outbound %q dialerProxy cannot reference itself", tag)
		}
		if dp == reservedXrayAPITag {
			return "", "", fmt.Errorf("outbound %q dialerProxy cannot reference %q", tag, reservedXrayAPITag)
		}
		if _, ok := outboundTags[dp]; !ok {
			return "", "", fmt.Errorf("outbound %q references unknown dialerProxy %q", tag, dp)
		}
	}

	routing := map[string]any{
		"domainStrategy": "AsIs",
		"rules":          []any{},
	}
	trimmedRT := strings.TrimSpace(string(routingRaw))
	if trimmedRT != "" && trimmedRT != "null" {
		var parsed map[string]any
		if err := json.Unmarshal([]byte(trimmedRT), &parsed); err != nil || parsed == nil {
			return "", "", errors.New("routing must be a JSON object")
		}
		routing = parsed
	}

	if ds, ok := routing["domainStrategy"].(string); ok && strings.TrimSpace(ds) != "" {
		switch ds {
		case "AsIs", "IPIfNonMatch", "IPOnDemand":
		default:
			return "", "", fmt.Errorf("unsupported routing domainStrategy %q", ds)
		}
	} else {
		if _, exists := routing["domainStrategy"]; exists && routing["domainStrategy"] != "" {
			return "", "", errors.New("routing.domainStrategy must be a string")
		}
		routing["domainStrategy"] = "AsIs"
	}

	if dm, exists := routing["domainMatcher"]; exists && dm != "" {
		dms, ok := dm.(string)
		if !ok {
			return "", "", errors.New("routing.domainMatcher must be a string")
		}
		switch dms {
		case "hybrid", "linear":
		default:
			return "", "", fmt.Errorf("unsupported routing domainMatcher %q", dms)
		}
	}

	balancerTags := make(map[string]struct{})
	if rawBalancers, exists := routing["balancers"]; exists && rawBalancers != nil {
		balancers, ok := rawBalancers.([]any)
		if !ok {
			return "", "", errors.New("routing.balancers must be an array")
		}
		for i, item := range balancers {
			b, ok := item.(map[string]any)
			if !ok || b == nil {
				return "", "", fmt.Errorf("routing.balancers[%d] must be an object", i)
			}
			tag, _ := b["tag"].(string)
			tag = strings.TrimSpace(tag)
			if tag == "" {
				return "", "", fmt.Errorf("routing.balancers[%d] tag is required", i)
			}
			if tag == reservedXrayAPITag {
				return "", "", fmt.Errorf("balancer tag %q is reserved", reservedXrayAPITag)
			}
			if _, exists := balancerTags[tag]; exists {
				return "", "", fmt.Errorf("duplicate balancer tag %q", tag)
			}
			b["tag"] = tag
			balancerTags[tag] = struct{}{}
			if sel, ok := b["selector"]; ok {
				if err := validateStringArray(sel, fmt.Sprintf("routing.balancers[%d].selector", i), true); err != nil {
					return "", "", err
				}
			}
		}
	}

	if rawRules, exists := routing["rules"]; exists && rawRules != nil {
		rules, ok := rawRules.([]any)
		if !ok {
			return "", "", errors.New("routing.rules must be an array")
		}
		for i, item := range rules {
			r, ok := item.(map[string]any)
			if !ok || r == nil {
				return "", "", fmt.Errorf("routing.rules[%d] must be an object", i)
			}
			if err := validateRoutingRule(r, i, outboundTags, balancerTags); err != nil {
				return "", "", err
			}
		}
	}

	obBytes, err := json.Marshal(outbounds)
	if err != nil {
		return "", "", err
	}
	rtBytes, err := json.Marshal(routing)
	if err != nil {
		return "", "", err
	}
	return string(obBytes), string(rtBytes), nil
}

func validateRoutingRule(r map[string]any, idx int, outboundTags, balancerTags map[string]struct{}) error {
	if typ, exists := r["type"]; exists {
		ts, ok := typ.(string)
		if !ok || (ts != "" && ts != "field") {
			return fmt.Errorf("routing.rules[%d] type must be \"field\"", idx)
		}
		if ts == "" {
			r["type"] = "field"
		}
	} else {
		r["type"] = "field"
	}

	outTag, hasOut := r["outboundTag"].(string)
	outTag = strings.TrimSpace(outTag)
	if _, rawHasOut := r["outboundTag"]; rawHasOut && !hasOut && r["outboundTag"] != nil {
		return fmt.Errorf("routing.rules[%d].outboundTag must be a string", idx)
	}
	balTag, hasBal := r["balancerTag"].(string)
	balTag = strings.TrimSpace(balTag)
	if _, rawHasBal := r["balancerTag"]; rawHasBal && !hasBal && r["balancerTag"] != nil {
		return fmt.Errorf("routing.rules[%d].balancerTag must be a string", idx)
	}

	if outTag != "" && balTag != "" {
		return fmt.Errorf("routing.rules[%d] cannot set both outboundTag and balancerTag", idx)
	}
	if outTag == "" && balTag == "" {
		return fmt.Errorf("routing.rules[%d] requires outboundTag or balancerTag", idx)
	}
	if outTag != "" {
		if outTag == reservedXrayAPITag {
			return fmt.Errorf("routing.rules[%d] cannot target reserved outbound %q", idx, reservedXrayAPITag)
		}
		if _, ok := outboundTags[outTag]; !ok {
			return fmt.Errorf("routing.rules[%d] references unknown outboundTag %q", idx, outTag)
		}
		r["outboundTag"] = outTag
	}
	if balTag != "" {
		if balTag == reservedXrayAPITag {
			return fmt.Errorf("routing.rules[%d] cannot target reserved balancer %q", idx, reservedXrayAPITag)
		}
		if _, ok := balancerTags[balTag]; !ok {
			return fmt.Errorf("routing.rules[%d] references unknown balancerTag %q", idx, balTag)
		}
		r["balancerTag"] = balTag
	}

	for _, field := range []string{"domain", "ip", "source", "user", "inboundTag", "protocol"} {
		val, exists := r[field]
		if !exists || val == nil {
			continue
		}
		if err := validateStringArray(val, fmt.Sprintf("routing.rules[%d].%s", idx, field), false); err != nil {
			return err
		}
		if field == "inboundTag" {
			for _, rawItem := range val.([]any) {
				if strings.TrimSpace(rawItem.(string)) == reservedXrayAPITag {
					return fmt.Errorf("routing.rules[%d].inboundTag cannot reference reserved tag %q", idx, reservedXrayAPITag)
				}
			}
		}
	}

	for _, field := range []string{"port", "sourcePort", "network"} {
		val, exists := r[field]
		if !exists || val == nil {
			continue
		}
		if _, ok := val.(string); !ok {
			return fmt.Errorf("routing.rules[%d].%s must be a string", idx, field)
		}
	}

	if !ruleHasCondition(r) {
		return fmt.Errorf("routing.rules[%d] must specify at least one match condition", idx)
	}
	return nil
}

func validateStringArray(val any, path string, nonEmpty bool) error {
	arr, ok := val.([]any)
	if !ok {
		return fmt.Errorf("%s must be a string array", path)
	}
	if nonEmpty && len(arr) == 0 {
		return fmt.Errorf("%s cannot be empty", path)
	}
	for _, item := range arr {
		s, ok := item.(string)
		if !ok || strings.TrimSpace(s) == "" {
			return fmt.Errorf("%s must contain non-empty strings", path)
		}
	}
	return nil
}

func ruleHasCondition(r map[string]any) bool {
	for _, field := range []string{"domain", "ip", "source", "user", "inboundTag", "protocol"} {
		if arr, ok := r[field].([]any); ok && len(arr) > 0 {
			return true
		}
	}
	for _, field := range []string{"port", "sourcePort", "network"} {
		if s, ok := r[field].(string); ok && strings.TrimSpace(s) != "" {
			return true
		}
	}
	if attrs, ok := r["attrs"].(map[string]any); ok && len(attrs) > 0 {
		return true
	}
	return false
}
