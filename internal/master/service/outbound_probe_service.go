package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/proto"
)

type OutboundProbeService struct {
	tunnels    *tunnel.Manager
	xrayCfg    *XrayConfigService
	singboxCfg *SingboxConfigService
}

func NewOutboundProbeService(tunnels *tunnel.Manager, xrayCfg *XrayConfigService, singboxCfg *SingboxConfigService) *OutboundProbeService {
	return &OutboundProbeService{
		tunnels:    tunnels,
		xrayCfg:    xrayCfg,
		singboxCfg: singboxCfg,
	}
}

type ProbeOutboundsInput struct {
	CoreType  proto.CoreType `json:"coreType"`
	Tags      []string       `json:"tags,omitempty"`
	Mode      string         `json:"mode,omitempty"` // "tcp" | "http"
	TargetURL string         `json:"targetUrl,omitempty"`
}

func (s *OutboundProbeService) ProbeNodeOutbounds(ctx context.Context, nodeID uint, in ProbeOutboundsInput) ([]proto.OutboundProbeResponse, error) {
	if s.tunnels == nil || !s.tunnels.IsOnline(nodeID) {
		return nil, errors.New("节点当前离线，无法执行出站测速")
	}
	ct := in.CoreType
	if ct == "" {
		ct = proto.CoreXray
	}
	var rawOutbounds []json.RawMessage
	switch ct {
	case proto.CoreXray:
		view, err := s.xrayCfg.GetNodeConfig(nodeID)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(view.Outbounds, &rawOutbounds); err != nil {
			return nil, fmt.Errorf("parse xray outbounds: %w", err)
		}
	case proto.CoreSingbox:
		view, err := s.singboxCfg.GetNodeConfig(nodeID)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(view.Outbounds, &rawOutbounds); err != nil {
			return nil, fmt.Errorf("parse sing-box outbounds: %w", err)
		}
	default:
		return nil, fmt.Errorf("outbound probing is not supported for core %q", ct)
	}

	tagFilter := make(map[string]struct{}, len(in.Tags))
	for _, t := range in.Tags {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			tagFilter[trimmed] = struct{}{}
		}
	}

	type targetItem struct {
		tag string
		raw json.RawMessage
	}
	targets := make([]targetItem, 0, len(rawOutbounds))
	for _, raw := range rawOutbounds {
		var meta struct {
			Tag string `json:"tag"`
		}
		if json.Unmarshal(raw, &meta) != nil || strings.TrimSpace(meta.Tag) == "" {
			continue
		}
		if len(tagFilter) > 0 {
			if _, ok := tagFilter[meta.Tag]; !ok {
				continue
			}
		}
		targets = append(targets, targetItem{tag: meta.Tag, raw: raw})
	}
	if len(targets) == 0 {
		return []proto.OutboundProbeResponse{}, nil
	}

	mode := strings.ToLower(strings.TrimSpace(in.Mode))
	if mode == "" {
		mode = "tcp"
	}

	results := make([]proto.OutboundProbeResponse, len(targets))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for i, item := range targets {
		wg.Add(1)
		go func(idx int, ti targetItem) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			res, err := s.tunnels.ProbeOutbound(ctx, nodeID, proto.OutboundProbeRequest{
				CoreType:  ct,
				Tag:       ti.tag,
				Outbound:  ti.raw,
				Mode:      mode,
				TargetURL: in.TargetURL,
				TimeoutMs: 6000,
			})
			if err != nil {
				errMsg := err.Error()
				if strings.Contains(errMsg, "HTTP 404") {
					errMsg = "当前节点 Agent 版本不支持出站测速，请先在节点页更新 Agent"
				}
				results[idx] = proto.OutboundProbeResponse{
					Tag:   ti.tag,
					Mode:  mode,
					OK:    false,
					Error: errMsg,
				}
				return
			}
			results[idx] = res
		}(i, item)
	}
	wg.Wait()
	return results, nil
}
