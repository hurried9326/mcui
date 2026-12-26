package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/netutil"
	"github.com/hurried9326/mcui/pkg/proto"
)

// Probe before taking the SQLite writer lock. This is advisory: offline or
// older agents (no probe endpoint) must still support deferred configuration.
// Transactional DB validation and the agent's apply-time check remain authoritative.
func (s *InboundService) preflightPort(ctx context.Context, id uint, in InboundInput, relocate bool) error {
	if s.probePort == nil || (in.Enable != nil && !*in.Enable) {
		return nil
	}
	var old model.Inbound
	if id != 0 {
		if err := s.db.WithContext(ctx).First(&old, id).Error; err != nil {
			return err
		}
		if in.Enable == nil && !old.Enable {
			return nil
		}
		if in.NodeID == 0 {
			in.NodeID = old.NodeID
		}
		if in.CoreType == "" {
			in.CoreType = old.CoreType
		}
		if in.Listen == "" {
			in.Listen = old.Listen
		}
		if len(in.Settings) == 0 {
			in.Settings = json.RawMessage(old.Settings)
		}
		if len(in.StreamSettings) == 0 {
			in.StreamSettings = json.RawMessage(old.StreamSettings)
		}
		if relocate {
			in.Protocol = old.Protocol
			if in.Port == 0 {
				in.Port = old.Port
			}
			settings, err := relocatedSettings(old, in.Port)
			if err != nil {
				return err
			}
			in.Settings = json.RawMessage(settings)
		}
	}
	if in.CoreType == "" {
		in.CoreType = proto.CoreXray
	}
	if in.Protocol == "socks5" {
		in.Protocol = proto.ProtocolSOCKS
	}
	if in.NodeID == 0 || !isProtocolSupportedByCore(in.CoreType, in.Protocol) {
		return nil
	}
	start, end, err := inboundPortRange(in.CoreType, in.Port, in.Settings, in.StreamSettings)
	if err != nil || start < 1 || end > 65535 {
		return nil // Let normal validation explain invalid input.
	}
	// Keep the existing named database conflict message when a managed
	// inbound is already listening. The writer checks again under lock.
	if err := s.checkPortConflicts(in, id); err != nil {
		return err
	}
	var settings struct {
		Network string
		UDP     bool
	}
	var stream struct{ Network, Security string }
	_ = json.Unmarshal(in.Settings, &settings)
	_ = json.Unmarshal(in.StreamSettings, &stream)
	if in.CoreType == proto.CoreSingbox && in.Protocol == proto.ProtocolShadowsocks && strings.EqualFold(stream.Security, "shadowtls") {
		settings.Network = "tcp" // inner SS is a detour, not a second socket
	}
	tcp, udp := netutil.InboundNetworks(in.CoreType, in.Protocol, stream.Network, settings.Network, settings.UDP)
	listen := strings.TrimSpace(in.Listen)
	if listen == "" {
		listen = "0.0.0.0"
	}
	if in.CoreType == proto.CoreMita {
		listen = ""
	}
	probeCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	probe := func(first, last int) error {
		if first > last {
			return nil
		}
		result, err := s.probePort(probeCtx, in.NodeID, proto.InboundPortProbe{Listen: listen, Start: first, End: last, TCP: tcp, UDP: udp})
		if err == nil && result.Conflict != "" {
			return fmt.Errorf("节点 #%d 监听端口已被占用，未保存入站 / inbound port in use: %s", in.NodeID, result.Conflict)
		}
		return ctx.Err()
	}
	if old.Enable && in.NodeID == old.NodeID {
		// Do not probe sockets that may belong to this very inbound. When
		// widening a range, still check both newly exposed ends.
		a, b, err := inboundPortRange(old.CoreType, old.Port, []byte(old.Settings), []byte(old.StreamSettings))
		if err == nil && start <= b && a <= end {
			if err := probe(start, a-1); err != nil {
				return err
			}
			return probe(b+1, end)
		}
	}
	return probe(start, end)
}
