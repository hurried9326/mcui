package service_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestXrayConfigServiceCRUDReconcileAndValidation(t *testing.T) {
	gdb := openReleaseTestDB(t)
	ctx := context.Background()

	nodes := service.NewNodeService(gdb, nil, nil)
	created, err := nodes.CreateNode(service.CreateNodeInput{Name: "hk-node", PublicHost: "hk.example.com"})
	if err != nil {
		t.Fatalf("create node: %v", err)
	}
	nodeID := created.Node.ID

	if err := gdb.Create(&model.NodeCore{
		NodeID: nodeID, CoreType: proto.CoreXray, Installed: true, State: proto.CoreStopped,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := gdb.Create(&model.Inbound{
		NodeID: nodeID, CoreType: proto.CoreXray, Tag: "ib-hk-443", Remark: "hk-vless", Enable: true, Port: 443, Protocol: proto.ProtocolVLESS,
	}).Error; err != nil {
		t.Fatal(err)
	}

	reconcile := service.NewReconcileService(gdb, nil)
	xrayCfg := service.NewXrayConfigService(gdb, reconcile)

	// 1. Default view before customization
	defView, err := xrayCfg.GetNodeConfig(nodeID)
	if err != nil {
		t.Fatalf("get default config: %v", err)
	}
	if !defView.IsDefault {
		t.Fatal("expected IsDefault=true initially")
	}

	// 2. Reject invalid configurations
	badInputs := []struct {
		name string
		in   service.NodeXrayConfigInput
		err  string
	}{
		{
			name: "empty outbounds",
			in:   service.NodeXrayConfigInput{Outbounds: json.RawMessage(`[]`), Routing: json.RawMessage(`{}`)},
			err:  "at least one outbound",
		},
		{
			name: "reserved mcui-api outbound tag",
			in:   service.NodeXrayConfigInput{Outbounds: json.RawMessage(`[{"tag":"mcui-api","protocol":"freedom"}]`), Routing: json.RawMessage(`{}`)},
			err:  "reserved",
		},
		{
			name: "unknown outboundTag in rule",
			in: service.NodeXrayConfigInput{
				Outbounds: json.RawMessage(`[{"tag":"direct","protocol":"freedom"}]`),
				Routing:   json.RawMessage(`{"domainStrategy":"AsIs","rules":[{"type":"field","ip":["geoip:private"],"outboundTag":"missing"}]}`),
			},
			err: "unknown outboundTag",
		},
		{
			name: "unknown dialerProxy",
			in: service.NodeXrayConfigInput{
				Outbounds: json.RawMessage(`[{"tag":"hop","protocol":"vless","streamSettings":{"sockopt":{"dialerProxy":"ghost"}}}]`),
				Routing:   json.RawMessage(`{"domainStrategy":"AsIs","rules":[]}`),
			},
			err: "unknown dialerProxy",
		},
		{
			name: "invalid domainStrategy",
			in: service.NodeXrayConfigInput{
				Outbounds: json.RawMessage(`[{"tag":"direct","protocol":"freedom"}]`),
				Routing:   json.RawMessage(`{"domainStrategy":"Bogus","rules":[]}`),
			},
			err: "domainStrategy",
		},
		{
			name: "rule without match condition",
			in: service.NodeXrayConfigInput{
				Outbounds: json.RawMessage(`[{"tag":"direct","protocol":"freedom"}]`),
				Routing:   json.RawMessage(`{"domainStrategy":"AsIs","rules":[{"type":"field","outboundTag":"direct"}]}`),
			},
			err: "match condition",
		},
	}

	for _, tc := range badInputs {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := xrayCfg.UpdateNodeConfig(ctx, nodeID, tc.in); err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("expected error containing %q, got %v", tc.err, err)
			}
		})
	}

	// 3. Save valid chained outbound + routing configuration
	validOutbounds := json.RawMessage(`[
		{"tag":"direct","protocol":"freedom","settings":{"domainStrategy":"UseIPv4"}},
		{"tag":"relay-jp","protocol":"vless","settings":{"vnext":[{"address":"jp.example.com","port":443,"users":[{"id":"01234567-89ab-cdef-0123-456789abcdef","encryption":"none"}]}]},"streamSettings":{"network":"tcp","security":"tls","sockopt":{"dialerProxy":"direct"}}},
		{"tag":"blocked","protocol":"blackhole","settings":{"response":{"type":"http"}}}
	]`)
	validRouting := json.RawMessage(`{
		"domainStrategy":"IPIfNonMatch",
		"domainMatcher":"hybrid",
		"rules":[
			{"type":"field","inboundTag":["ib-hk-443"],"domain":["geosite:openai"],"outboundTag":"relay-jp"},
			{"type":"field","ip":["geoip:private"],"outboundTag":"blocked"}
		]
	}`)

	saved, err := xrayCfg.UpdateNodeConfig(ctx, nodeID, service.NodeXrayConfigInput{
		Outbounds: validOutbounds,
		Routing:   validRouting,
	})
	if err != nil {
		t.Fatalf("update node xray config: %v", err)
	}
	if saved.IsDefault || saved.SyncStatus != "pending" {
		t.Fatalf("unexpected saved view: %+v", saved)
	}

	// 4. BuildDesiredSpec includes outbounds & routing for Xray, not Mita
	xraySpec, err := reconcile.BuildDesiredSpec(nodeID, proto.CoreXray)
	if err != nil {
		t.Fatalf("BuildDesiredSpec xray: %v", err)
	}
	if len(xraySpec.Outbounds) == 0 || len(xraySpec.Routing) == 0 {
		t.Fatalf("expected outbounds and routing in DesiredCoreSpec, got %+v", xraySpec)
	}

	// 5. Reset restores default
	resetView, err := xrayCfg.ResetNodeConfig(ctx, nodeID)
	if err != nil {
		t.Fatalf("reset node xray config: %v", err)
	}
	if !resetView.IsDefault {
		t.Fatal("expected IsDefault=true after reset")
	}
	xraySpecAfterReset, err := reconcile.BuildDesiredSpec(nodeID, proto.CoreXray)
	if err != nil {
		t.Fatalf("BuildDesiredSpec after reset: %v", err)
	}
	if len(xraySpecAfterReset.Outbounds) != 0 || len(xraySpecAfterReset.Routing) != 0 {
		t.Fatalf("expected empty outbounds/routing after reset, got %+v", xraySpecAfterReset)
	}

	// 6. DeleteNode removes NodeXrayConfig
	if _, err := xrayCfg.UpdateNodeConfig(ctx, nodeID, service.NodeXrayConfigInput{
		Outbounds: validOutbounds,
		Routing:   validRouting,
	}); err != nil {
		t.Fatalf("re-save before delete: %v", err)
	}
	if err := nodes.DeleteNode(nodeID); err != nil {
		t.Fatalf("DeleteNode: %v", err)
	}
	var count int64
	if err := gdb.Model(&model.NodeXrayConfig{}).Where("node_id = ?", nodeID).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("expected NodeXrayConfig to be deleted with node, found %d", count)
	}
}
