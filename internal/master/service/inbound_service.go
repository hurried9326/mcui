package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"github.com/hurried9326/mcui/pkg/mieru"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
)

type InboundService struct {
	db        *gorm.DB
	reconcile *ReconcileService
}

func NewInboundService(gdb *gorm.DB, reconcile *ReconcileService) *InboundService {
	return &InboundService{db: gdb, reconcile: reconcile}
}

type InboundInput struct {
	NodeID          uint               `json:"nodeId"`
	CoreType        proto.CoreType     `json:"coreType"`
	Remark          string             `json:"remark"`
	Enable          *bool              `json:"enable,omitempty"`
	Listen          string             `json:"listen"`
	ConnectIPFamily string             `json:"connectIpFamily"`
	Port            int                `json:"port"`
	Protocol        proto.ProtocolType `json:"protocol"`
	Settings        json.RawMessage    `json:"settings,omitempty"`
	StreamSettings  json.RawMessage    `json:"streamSettings,omitempty"`
	Sniffing        json.RawMessage    `json:"sniffing,omitempty"`
}

func isProtocolSupportedByCore(coreType proto.CoreType, protocol proto.ProtocolType) bool {
	switch coreType {
	case proto.CoreMita:
		return protocol == proto.ProtocolMieru
	case proto.CoreXray:
		switch protocol {
		case proto.ProtocolVLESS, proto.ProtocolVMess, proto.ProtocolTrojan, proto.ProtocolShadowsocks:
			return true
		}
		return false
	case proto.CoreSingbox:
		switch protocol {
		case proto.ProtocolHysteria2, proto.ProtocolTUIC, proto.ProtocolAnyTLS,
			proto.ProtocolVLESS, proto.ProtocolShadowsocks, proto.ProtocolTrojan,
			proto.ProtocolVMess, proto.ProtocolNaive:
			return true
		}
		return false
	default:
		return false
	}
}

func validateInboundInput(in InboundInput) error {
	if in.NodeID == 0 {
		return errors.New("nodeId is required")
	}
	if in.Port < 1 || in.Port > 65535 {
		return errors.New("port must be between 1 and 65535")
	}
	if in.ConnectIPFamily != "" && in.ConnectIPFamily != "ipv4" && in.ConnectIPFamily != "ipv6" {
		return errors.New("connectIpFamily must be ipv4 or ipv6")
	}
	switch in.Protocol {
	case proto.ProtocolVLESS, proto.ProtocolVMess, proto.ProtocolTrojan, proto.ProtocolShadowsocks, proto.ProtocolMieru,
		proto.ProtocolHysteria2, proto.ProtocolTUIC, proto.ProtocolAnyTLS, proto.ProtocolNaive:
	default:
		return fmt.Errorf("unsupported protocol %q", in.Protocol)
	}
	for _, raw := range []json.RawMessage{in.Settings, in.StreamSettings, in.Sniffing} {
		if len(raw) > 0 && !json.Valid(raw) {
			return errors.New("invalid JSON in inbound settings/streamSettings/sniffing")
		}
	}
	ct := in.CoreType
	if ct == "" {
		ct = proto.CoreXray
	}
	if !isProtocolSupportedByCore(ct, in.Protocol) {
		return fmt.Errorf("protocol %q is incompatible with core %q", in.Protocol, ct)
	}
	if ct == proto.CoreMita {
		_, _, _, _, err := mieru.Parse(in.Settings, in.StreamSettings, in.Port)
		if err != nil {
			return err
		}
	} else {
		var settings map[string]any
		if len(in.Settings) > 0 {
			if err := json.Unmarshal(in.Settings, &settings); err != nil || settings == nil {
				return errors.New("settings must be a JSON object")
			}
		}
		var stream map[string]any
		if len(in.StreamSettings) > 0 {
			if err := json.Unmarshal(in.StreamSettings, &stream); err != nil || stream == nil {
				return errors.New("streamSettings must be a JSON object")
			}
		}
		if ct == proto.CoreSingbox {
			if err := validateSingboxInbound(in.Protocol, settings, stream); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateSingboxInbound(protocol proto.ProtocolType, settings, stream map[string]any) error {
	sec, _ := stream["security"].(string)
	sec = strings.ToLower(strings.TrimSpace(sec))
	switch protocol {
	case proto.ProtocolHysteria2, proto.ProtocolTUIC, proto.ProtocolAnyTLS, proto.ProtocolNaive:
		if sec != "" && sec != "tls" {
			return fmt.Errorf("%s requires TLS security", protocol)
		}
	case proto.ProtocolVMess:
		if sec == "reality" {
			return errors.New("VMess does not support REALITY security")
		}
	}
	if protocol == proto.ProtocolHysteria2 {
		for _, k := range []string{"upMbps", "up_mbps", "downMbps", "down_mbps"} {
			if v, ok := settings[k].(float64); ok && v < 0 {
				return fmt.Errorf("%s must not be negative", k)
			}
		}
	}
	if protocol == proto.ProtocolTUIC {
		for _, k := range []string{"congestionControl", "congestion_control"} {
			if v, ok := settings[k].(string); ok && strings.TrimSpace(v) != "" {
				switch strings.TrimSpace(v) {
				case "bbr", "cubic", "new_reno":
				default:
					return fmt.Errorf("unsupported TUIC congestion control %q", v)
				}
			}
		}
	}
	return nil
}

// Keep the indexed port equal to the first port of a Mieru range.
func normalizeMieruPort(in *InboundInput) {
	if in.CoreType == proto.CoreMita {
		_, _, first, _, err := mieru.Parse(in.Settings, in.StreamSettings, in.Port)
		if err == nil {
			in.Port = first
		}
	}
}

func (s *InboundService) checkPortConflicts(in InboundInput, exclude uint) error {
	var existing []model.Inbound
	if err := s.db.Where("node_id = ? AND id <> ?", in.NodeID, exclude).Find(&existing).Error; err != nil {
		return err
	}
	start, end := in.Port, in.Port
	if in.CoreType == proto.CoreMita {
		_, _, start, end, _ = mieru.Parse(in.Settings, in.StreamSettings, in.Port)
	}
	for _, ib := range existing {
		a, b := ib.Port, ib.Port
		if ib.CoreType == proto.CoreMita {
			_, _, a, b, _ = mieru.Parse(json.RawMessage(ib.Settings), json.RawMessage(ib.StreamSettings), ib.Port)
		}
		if start <= b && a <= end {
			return fmt.Errorf("port range conflicts with inbound %q", ib.Remark)
		}
	}
	return nil
}

func (s *InboundService) ListInbounds(nodeID uint) ([]model.Inbound, error) {
	var list []model.Inbound
	q := s.db.Order("id ASC")
	if nodeID > 0 {
		q = q.Where("node_id = ?", nodeID)
	}
	if err := q.Find(&list).Error; err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return list, nil
	}

	var nodes []model.Node
	_ = s.db.Select("id, name").Find(&nodes).Error
	nodeNames := make(map[uint]string, len(nodes))
	for _, n := range nodes {
		nodeNames[n.ID] = n.Name
	}

	type countRow struct {
		InboundID uint
		Cnt       int
	}
	var counts []countRow
	_ = s.db.Table("client_inbounds").
		Select("inbound_id, COUNT(*) AS cnt").
		Group("inbound_id").
		Scan(&counts).Error
	countMap := make(map[uint]int, len(counts))
	for _, c := range counts {
		countMap[c.InboundID] = c.Cnt
	}

	for i := range list {
		list[i].NodeName = nodeNames[list[i].NodeID]
		list[i].ClientCount = countMap[list[i].ID]
	}
	return list, nil
}

func (s *InboundService) CreateInbound(ctx context.Context, in InboundInput) (*model.Inbound, error) {
	if in.CoreType == "" {
		in.CoreType = proto.CoreXray
	}
	if in.ConnectIPFamily == "" {
		in.ConnectIPFamily = "ipv4"
	}
	if err := validateInboundInput(in); err != nil {
		return nil, err
	}
	normalizeMieruPort(&in)
	if err := prepareSS2022Settings(&in, ""); err != nil {
		return nil, err
	}

	var node model.Node
	if err := s.db.First(&node, in.NodeID).Error; err != nil {
		return nil, fmt.Errorf("node not found: %w", err)
	}

	// Enforce your workflow rule: the core must be installed on the node before creating an inbound on it.
	var nc model.NodeCore
	if err := s.db.Where("node_id = ? AND core_type = ? AND installed = ?", in.NodeID, in.CoreType, true).First(&nc).Error; err != nil {
		return nil, fmt.Errorf("core %q is not installed on node %q yet; install the core first", in.CoreType, node.Name)
	}

	if err := s.checkPortConflicts(in, 0); err != nil {
		return nil, err
	}

	suffix, _ := crypto.RandomHex(4)
	tag := fmt.Sprintf("ib-%d-%d-%s", in.NodeID, in.Port, suffix)

	enable := true
	if in.Enable != nil {
		enable = *in.Enable
	}
	listen := strings.TrimSpace(in.Listen)
	if listen == "" {
		listen = "0.0.0.0"
	}
	remark := strings.TrimSpace(in.Remark)
	if remark == "" {
		remark = fmt.Sprintf("%s-%s-%d", node.Name, in.Protocol, in.Port)
	}

	defaultStream := `{"network":"tcp","security":"none"}`
	switch in.Protocol {
	case proto.ProtocolHysteria2, proto.ProtocolTUIC:
		defaultStream = `{"network":"udp","security":"tls"}`
	case proto.ProtocolAnyTLS, proto.ProtocolNaive:
		defaultStream = `{"network":"tcp","security":"tls"}`
	}

	ib := model.Inbound{
		NodeID:          in.NodeID,
		CoreType:        in.CoreType,
		Tag:             tag,
		Remark:          remark,
		Enable:          enable,
		Listen:          listen,
		ConnectIPFamily: in.ConnectIPFamily,
		Port:            in.Port,
		Protocol:        in.Protocol,
		Settings:        defaultJSONText(in.Settings, "{}"),
		StreamSettings:  defaultJSONText(in.StreamSettings, defaultStream),
		Sniffing:        defaultJSONText(in.Sniffing, `{"enabled":true,"destOverride":["http","tls","quic"]}`),
	}
	if err := s.db.Create(&ib).Error; err != nil {
		return nil, err
	}
	ib.NodeName = node.Name

	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{ib.NodeID})
	ib.SyncStatus = syncResult.SyncStatus
	ib.SyncErrors = syncResult.SyncErrors
	return &ib, nil
}

func (s *InboundService) UpdateInbound(ctx context.Context, id uint, in InboundInput) (*model.Inbound, error) {
	var ib model.Inbound
	if err := s.db.First(&ib, id).Error; err != nil {
		return nil, err
	}
	if in.NodeID == 0 {
		in.NodeID = ib.NodeID
	}
	if in.CoreType == "" {
		in.CoreType = ib.CoreType
	}
	if err := validateInboundInput(in); err != nil {
		return nil, err
	}
	if err := prepareSS2022Settings(&in, ib.Settings); err != nil {
		return nil, err
	}

	if in.NodeID != ib.NodeID || in.CoreType != ib.CoreType {
		var core model.NodeCore
		if err := s.db.Where("node_id = ? AND core_type = ? AND installed = ?", in.NodeID, in.CoreType, true).First(&core).Error; err != nil {
			return nil, fmt.Errorf("core %q is not installed on target node", in.CoreType)
		}
	}
	if len(in.Settings) == 0 {
		in.Settings = json.RawMessage(ib.Settings)
	}
	if len(in.StreamSettings) == 0 {
		in.StreamSettings = json.RawMessage(ib.StreamSettings)
	}
	if err := validateInboundInput(in); err != nil {
		return nil, err
	}
	normalizeMieruPort(&in)
	if err := s.checkPortConflicts(in, ib.ID); err != nil {
		return nil, err
	}

	oldNodeID := ib.NodeID
	updates := map[string]any{
		"node_id":   in.NodeID,
		"core_type": in.CoreType,
		"port":      in.Port,
		"protocol":  in.Protocol,
	}
	if remark := strings.TrimSpace(in.Remark); remark != "" {
		updates["remark"] = remark
	}
	if in.Enable != nil {
		updates["enable"] = *in.Enable
	}
	if in.ConnectIPFamily != "" {
		updates["connect_ip_family"] = in.ConnectIPFamily
	}
	if listen := strings.TrimSpace(in.Listen); listen != "" {
		updates["listen"] = listen
	}
	if len(in.Settings) > 0 {
		updates["settings"] = string(in.Settings)
	}
	if len(in.StreamSettings) > 0 {
		updates["stream_settings"] = string(in.StreamSettings)
	}
	if len(in.Sniffing) > 0 {
		updates["sniffing"] = string(in.Sniffing)
	}

	if err := s.db.Model(&model.Inbound{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		return nil, err
	}
	if err := s.db.First(&ib, id).Error; err != nil {
		return nil, err
	}

	syncResult := reconcileNodes(ctx, s.db, s.reconcile, []uint{oldNodeID, ib.NodeID})
	ib.SyncStatus = syncResult.SyncStatus
	ib.SyncErrors = syncResult.SyncErrors
	return &ib, nil
}

func (s *InboundService) SetConnectIPFamily(id uint, family string) (*model.Inbound, error) {
	if family != "ipv4" && family != "ipv6" {
		return nil, errors.New("connectIpFamily must be ipv4 or ipv6")
	}
	if err := s.db.Model(&model.Inbound{}).Where("id = ?", id).Update("connect_ip_family", family).Error; err != nil {
		return nil, err
	}
	var ib model.Inbound
	if err := s.db.First(&ib, id).Error; err != nil {
		return nil, err
	}
	return &ib, nil
}

func prepareSS2022Settings(in *InboundInput, previous string) error {
	if in.Protocol != proto.ProtocolShadowsocks || len(in.Settings) == 0 {
		return nil
	}
	var settings map[string]any
	if err := json.Unmarshal(in.Settings, &settings); err != nil || settings == nil {
		return errors.New("invalid Shadowsocks settings")
	}
	method, _ := settings["method"].(string)
	if !strings.HasPrefix(method, "2022-blake3-") {
		return nil
	}
	var old map[string]any
	_ = json.Unmarshal([]byte(previous), &old)
	key, _ := settings["password"].(string)
	if key == "" && old["method"] == method {
		key, _ = old["password"].(string)
	}
	if key == "" {
		n, err := crypto.Shadowsocks2022KeySize(method)
		if err != nil {
			return err
		}
		key, err = crypto.RandomBase64(n)
		if err != nil {
			return err
		}
	}
	if err := crypto.ValidateShadowsocks2022Key(method, key); err != nil {
		return err
	}
	settings["password"] = key
	raw, err := json.Marshal(settings)
	if err == nil {
		in.Settings = raw
	}
	return err
}

func (s *InboundService) DeleteInbound(ctx context.Context, id uint) (ConfigSyncResult, error) {
	var ib model.Inbound
	if err := s.db.First(&ib, id).Error; err != nil {
		return ConfigSyncResult{}, err
	}
	err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("inbound_id = ?", id).Delete(&model.ClientInbound{}).Error; err != nil {
			return err
		}
		return tx.Delete(&model.Inbound{}, id).Error
	})
	if err != nil {
		return ConfigSyncResult{}, err
	}
	return reconcileNodes(ctx, s.db, s.reconcile, []uint{ib.NodeID}), nil
}

func defaultJSONText(raw json.RawMessage, fallback string) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return fallback
	}
	return trimmed
}
