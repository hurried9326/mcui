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
	Outbounds        json.RawMessage `json:"outbounds"`
	Routing          json.RawMessage `json:"routing"`
	DNS              json.RawMessage `json:"dns,omitempty"`
	FakeDNS          json.RawMessage `json:"fakedns,omitempty"`
	Observatory      json.RawMessage `json:"observatory,omitempty"`
	BurstObservatory json.RawMessage `json:"burstObservatory,omitempty"`
	Reverse          json.RawMessage `json:"reverse,omitempty"`
}

type NodeXrayConfigView struct {
	NodeID           uint            `json:"nodeId"`
	NodeName         string          `json:"nodeName"`
	IsDefault        bool            `json:"isDefault"`
	Outbounds        json.RawMessage `json:"outbounds"`
	Routing          json.RawMessage `json:"routing"`
	DNS              json.RawMessage `json:"dns,omitempty"`
	FakeDNS          json.RawMessage `json:"fakedns,omitempty"`
	Observatory      json.RawMessage `json:"observatory,omitempty"`
	BurstObservatory json.RawMessage `json:"burstObservatory,omitempty"`
	Reverse          json.RawMessage `json:"reverse,omitempty"`
	UpdatedAt        int64           `json:"updatedAt,omitempty"`
	SyncStatus       string          `json:"syncStatus,omitempty"`
	SyncErrors       []string        `json:"syncErrors,omitempty"`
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
		NodeID:           node.ID,
		NodeName:         node.Name,
		IsDefault:        false,
		Outbounds:        json.RawMessage(stored.Outbounds),
		Routing:          json.RawMessage(stored.Routing),
		DNS:              rawOrNil(stored.DNS),
		FakeDNS:          rawOrNil(stored.FakeDNS),
		Observatory:      rawOrNil(stored.Observatory),
		BurstObservatory: rawOrNil(stored.BurstObservatory),
		Reverse:          rawOrNil(stored.Reverse),
		UpdatedAt:        stored.UpdatedAt,
	}, nil
}

func (s *XrayConfigService) UpdateNodeConfig(ctx context.Context, nodeID uint, in NodeXrayConfigInput) (*NodeXrayConfigView, error) {
	var node model.Node
	if err := s.db.Select("id", "name").First(&node, nodeID).Error; err != nil {
		return nil, err
	}

	norm, err := ValidateFullXrayConfig(in)
	if err != nil {
		return nil, err
	}

	rec := model.NodeXrayConfig{
		NodeID:           nodeID,
		Outbounds:        norm.Outbounds,
		Routing:          norm.Routing,
		DNS:              norm.DNS,
		FakeDNS:          norm.FakeDNS,
		Observatory:      norm.Observatory,
		BurstObservatory: norm.BurstObservatory,
		Reverse:          norm.Reverse,
	}
	if err := s.db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "node_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"outbounds", "routing", "dns", "fake_dns", "observatory", "burst_observatory", "reverse", "updated_at",
		}),
	}).Create(&rec).Error; err != nil {
		return nil, err
	}

	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{nodeID})
	return &NodeXrayConfigView{
		NodeID:           node.ID,
		NodeName:         node.Name,
		IsDefault:        false,
		Outbounds:        json.RawMessage(norm.Outbounds),
		Routing:          json.RawMessage(norm.Routing),
		DNS:              rawOrNil(norm.DNS),
		FakeDNS:          rawOrNil(norm.FakeDNS),
		Observatory:      rawOrNil(norm.Observatory),
		BurstObservatory: rawOrNil(norm.BurstObservatory),
		Reverse:          rawOrNil(norm.Reverse),
		UpdatedAt:        rec.UpdatedAt,
		SyncStatus:       syncResult.SyncStatus,
		SyncErrors:       syncResult.SyncErrors,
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

type normalizedXrayConfig struct {
	Outbounds        string
	Routing          string
	DNS              string
	FakeDNS          string
	Observatory      string
	BurstObservatory string
	Reverse          string
}

// ValidateXrayConfig validates user-supplied Xray outbounds and routing JSON.
func ValidateXrayConfig(outboundsRaw, routingRaw json.RawMessage) (string, string, error) {
	norm, err := ValidateFullXrayConfig(NodeXrayConfigInput{
		Outbounds: outboundsRaw,
		Routing:   routingRaw,
	})
	if err != nil {
		return "", "", err
	}
	return norm.Outbounds, norm.Routing, nil
}

// ValidateFullXrayConfig validates outbounds, routing, and optional Xray top-level sections
// (dns, fakedns, observatory, burstObservatory, reverse).
func ValidateFullXrayConfig(in NodeXrayConfigInput) (normalizedXrayConfig, error) {
	trimmedOB := strings.TrimSpace(string(in.Outbounds))
	if trimmedOB == "" || trimmedOB == "null" {
		return normalizedXrayConfig{}, errors.New("outbounds must be a non-empty JSON array")
	}

	var outbounds []map[string]any
	if err := json.Unmarshal([]byte(trimmedOB), &outbounds); err != nil {
		return normalizedXrayConfig{}, fmt.Errorf("invalid outbounds JSON: %w", err)
	}
	if len(outbounds) == 0 {
		return normalizedXrayConfig{}, errors.New("at least one outbound is required")
	}

	outboundTags := make(map[string]struct{}, len(outbounds))
	dialerRefs := make(map[string]string)
	for i, ob := range outbounds {
		if ob == nil {
			return normalizedXrayConfig{}, fmt.Errorf("outbound[%d] must be a JSON object", i)
		}
		tag, _ := ob["tag"].(string)
		tag = strings.TrimSpace(tag)
		if tag == "" {
			return normalizedXrayConfig{}, fmt.Errorf("outbound[%d] tag is required", i)
		}
		if tag == reservedXrayAPITag {
			return normalizedXrayConfig{}, fmt.Errorf("outbound tag %q is reserved", reservedXrayAPITag)
		}
		if _, exists := outboundTags[tag]; exists {
			return normalizedXrayConfig{}, fmt.Errorf("duplicate outbound tag %q", tag)
		}
		ob["tag"] = tag
		outboundTags[tag] = struct{}{}

		protocol, _ := ob["protocol"].(string)
		protocol = strings.TrimSpace(protocol)
		if protocol == "" {
			return normalizedXrayConfig{}, fmt.Errorf("outbound %q protocol is required", tag)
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
			return normalizedXrayConfig{}, fmt.Errorf("outbound %q dialerProxy cannot reference itself", tag)
		}
		if dp == reservedXrayAPITag {
			return normalizedXrayConfig{}, fmt.Errorf("outbound %q dialerProxy cannot reference %q", tag, reservedXrayAPITag)
		}
		if _, ok := outboundTags[dp]; !ok {
			return normalizedXrayConfig{}, fmt.Errorf("outbound %q references unknown dialerProxy %q", tag, dp)
		}
	}

	routing := map[string]any{
		"domainStrategy": "AsIs",
		"rules":          []any{},
	}
	trimmedRT := strings.TrimSpace(string(in.Routing))
	if trimmedRT != "" && trimmedRT != "null" {
		var parsed map[string]any
		if err := json.Unmarshal([]byte(trimmedRT), &parsed); err != nil || parsed == nil {
			return normalizedXrayConfig{}, errors.New("routing must be a JSON object")
		}
		routing = parsed
	}

	if ds, ok := routing["domainStrategy"].(string); ok && strings.TrimSpace(ds) != "" {
		switch ds {
		case "AsIs", "IPIfNonMatch", "IPOnDemand":
		default:
			return normalizedXrayConfig{}, fmt.Errorf("unsupported routing domainStrategy %q", ds)
		}
	} else {
		if _, exists := routing["domainStrategy"]; exists && routing["domainStrategy"] != "" {
			return normalizedXrayConfig{}, errors.New("routing.domainStrategy must be a string")
		}
		routing["domainStrategy"] = "AsIs"
	}

	if dm, exists := routing["domainMatcher"]; exists && dm != "" {
		dms, ok := dm.(string)
		if !ok {
			return normalizedXrayConfig{}, errors.New("routing.domainMatcher must be a string")
		}
		switch dms {
		case "hybrid", "linear":
		default:
			return normalizedXrayConfig{}, fmt.Errorf("unsupported routing domainMatcher %q", dms)
		}
	}

	balancerTags := make(map[string]struct{})
	if rawBalancers, exists := routing["balancers"]; exists && rawBalancers != nil {
		balancers, ok := rawBalancers.([]any)
		if !ok {
			return normalizedXrayConfig{}, errors.New("routing.balancers must be an array")
		}
		for i, item := range balancers {
			b, ok := item.(map[string]any)
			if !ok || b == nil {
				return normalizedXrayConfig{}, fmt.Errorf("routing.balancers[%d] must be an object", i)
			}
			tag, _ := b["tag"].(string)
			tag = strings.TrimSpace(tag)
			if tag == "" {
				return normalizedXrayConfig{}, fmt.Errorf("routing.balancers[%d] tag is required", i)
			}
			if tag == reservedXrayAPITag {
				return normalizedXrayConfig{}, fmt.Errorf("balancer tag %q is reserved", reservedXrayAPITag)
			}
			if _, exists := balancerTags[tag]; exists {
				return normalizedXrayConfig{}, fmt.Errorf("duplicate balancer tag %q", tag)
			}
			b["tag"] = tag
			balancerTags[tag] = struct{}{}
			if sel, ok := b["selector"]; ok {
				if err := validateStringArray(sel, fmt.Sprintf("routing.balancers[%d].selector", i), true); err != nil {
					return normalizedXrayConfig{}, err
				}
			}
			if fb, ok := b["fallbackTag"].(string); ok && strings.TrimSpace(fb) != "" {
				fb = strings.TrimSpace(fb)
				if fb == reservedXrayAPITag {
					return normalizedXrayConfig{}, fmt.Errorf("balancer %q fallbackTag cannot reference %q", tag, reservedXrayAPITag)
				}
				if _, ok := outboundTags[fb]; !ok {
					return normalizedXrayConfig{}, fmt.Errorf("balancer %q fallbackTag references unknown outbound %q", tag, fb)
				}
			}
		}
	}

	if rawRules, exists := routing["rules"]; exists && rawRules != nil {
		rules, ok := rawRules.([]any)
		if !ok {
			return normalizedXrayConfig{}, errors.New("routing.rules must be an array")
		}
		for i, item := range rules {
			r, ok := item.(map[string]any)
			if !ok || r == nil {
				return normalizedXrayConfig{}, fmt.Errorf("routing.rules[%d] must be an object", i)
			}
			if err := validateRoutingRule(r, i, outboundTags, balancerTags); err != nil {
				return normalizedXrayConfig{}, err
			}
		}
	}

	obBytes, err := json.Marshal(outbounds)
	if err != nil {
		return normalizedXrayConfig{}, err
	}
	rtBytes, err := json.Marshal(routing)
	if err != nil {
		return normalizedXrayConfig{}, err
	}
	dnsText, err := normalizeOptionalJSONObject(in.DNS, "dns")
	if err != nil {
		return normalizedXrayConfig{}, err
	}
	fakeDNSText, err := normalizeOptionalJSONAny(in.FakeDNS, "fakedns")
	if err != nil {
		return normalizedXrayConfig{}, err
	}
	obsText, err := normalizeOptionalJSONObject(in.Observatory, "observatory")
	if err != nil {
		return normalizedXrayConfig{}, err
	}
	burstText, err := normalizeOptionalJSONObject(in.BurstObservatory, "burstObservatory")
	if err != nil {
		return normalizedXrayConfig{}, err
	}
	revText, err := normalizeOptionalJSONObject(in.Reverse, "reverse")
	if err != nil {
		return normalizedXrayConfig{}, err
	}

	return normalizedXrayConfig{
		Outbounds:        string(obBytes),
		Routing:          string(rtBytes),
		DNS:              dnsText,
		FakeDNS:          fakeDNSText,
		Observatory:      obsText,
		BurstObservatory: burstText,
		Reverse:          revText,
	}, nil
}

func normalizeOptionalJSONObject(raw json.RawMessage, name string) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "", nil
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil || obj == nil {
		return "", fmt.Errorf("%s must be a JSON object", name)
	}
	b, err := json.Marshal(obj)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func normalizeOptionalJSONAny(raw json.RawMessage, name string) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return "", nil
	}
	var val any
	if err := json.Unmarshal([]byte(trimmed), &val); err != nil || val == nil {
		return "", fmt.Errorf("invalid %s JSON", name)
	}
	b, err := json.Marshal(val)
	if err != nil {
		return "", err
	}
	return string(b), nil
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

	if enabled, exists := r["enabled"]; exists && enabled != nil {
		if _, ok := enabled.(bool); !ok {
			return fmt.Errorf("routing.rules[%d].enabled must be a boolean", idx)
		}
	}
	if comment, exists := r["comment"]; exists && comment != nil {
		if _, ok := comment.(string); !ok {
			return fmt.Errorf("routing.rules[%d].comment must be a string", idx)
		}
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

	for _, field := range []string{"domain", "ip", "source", "sourceIP", "user", "inboundTag", "protocol"} {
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

	for _, field := range []string{"port", "sourcePort", "localPort", "vlessRoute", "network"} {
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
	for _, field := range []string{"domain", "ip", "source", "sourceIP", "user", "inboundTag", "protocol"} {
		if arr, ok := r[field].([]any); ok && len(arr) > 0 {
			return true
		}
	}
	for _, field := range []string{"port", "sourcePort", "localPort", "vlessRoute", "network"} {
		if s, ok := r[field].(string); ok && strings.TrimSpace(s) != "" {
			return true
		}
	}
	if attrs, ok := r["attrs"].(map[string]any); ok && len(attrs) > 0 {
		return true
	}
	return false
}
