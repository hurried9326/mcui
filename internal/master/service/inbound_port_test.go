package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
)

func TestProbeRangeOnlyChecksNewPorts(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Inbound{}); err != nil {
		t.Fatal(err)
	}
	old := model.Inbound{NodeID: 1, CoreType: proto.CoreMita, Protocol: proto.ProtocolMieru, Port: 3001, Enable: true, Settings: `{"portRange":"3001-3003"}`, StreamSettings: `{"network":"udp"}`}
	if err := db.Create(&old).Error; err != nil {
		t.Fatal(err)
	}
	s := NewInboundService(db, nil)
	var probes []proto.InboundPortProbe
	s.probePort = func(_ context.Context, _ uint, req proto.InboundPortProbe) (proto.InboundPortProbeResult, error) {
		probes = append(probes, req)
		return proto.InboundPortProbeResult{}, nil
	}
	in := InboundInput{Port: 3000, Protocol: proto.ProtocolMieru, Settings: []byte(`{"portRange":"3000-3005"}`)}
	if err := s.preflightPort(context.Background(), old.ID, in, false); err != nil {
		t.Fatal(err)
	}
	if len(probes) != 2 || probes[0] != (proto.InboundPortProbe{Start: 3000, End: 3000, UDP: true}) || probes[1] != (proto.InboundPortProbe{Start: 3004, End: 3005, UDP: true}) {
		t.Fatalf("unexpected probes: %+v", probes)
	}
}

func TestInboundPortProbeBeforeWrite(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Node{}, &model.NodeCore{}, &model.Inbound{}); err != nil {
		t.Fatal(err)
	}
	node := model.Node{Name: "test", Enabled: true}
	if err := db.Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.NodeCore{NodeID: node.ID, CoreType: proto.CoreXray, Installed: true}).Error; err != nil {
		t.Fatal(err)
	}
	s := NewInboundService(db, nil)
	ctx := context.Background()
	in := InboundInput{NodeID: node.ID, CoreType: proto.CoreXray, Protocol: proto.ProtocolVLESS, Port: 443}
	calls := 0
	s.probePort = func(ctx context.Context, nodeID uint, req proto.InboundPortProbe) (proto.InboundPortProbeResult, error) {
		calls++
		if _, ok := ctx.Deadline(); !ok {
			t.Error("probe has no timeout")
		}
		if nodeID == 0 || !req.TCP || req.UDP || req.Start != 443 || req.End != 443 || req.Listen != "0.0.0.0" {
			t.Fatalf("unexpected probe: %d %+v", nodeID, req)
		}
		return proto.InboundPortProbeResult{Conflict: "listen tcp 0.0.0.0:443: bind: address already in use"}, nil
	}
	check := func(_ *model.Inbound, err error) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), "0.0.0.0:443") {
			t.Fatalf("missing conflict: %v", err)
		}
	}
	check(s.CreateInbound(ctx, in))
	old := model.Inbound{NodeID: node.ID, CoreType: proto.CoreXray, Protocol: proto.ProtocolVLESS, Port: 8443, Tag: "old", Enable: true, Listen: "0.0.0.0", Settings: "{}", StreamSettings: "{}"}
	if err := db.Create(&old).Error; err != nil {
		t.Fatal(err)
	}
	check(s.UpdateInbound(ctx, old.ID, in))
	check(s.CloneInbound(ctx, old.ID, CloneInboundInput{Port: 443}))
	check(s.MoveInbound(ctx, old.ID, MoveInboundInput{TargetNodeID: node.ID + 1, Port: 443}))
	var rows []model.Inbound
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].NodeID != node.ID || rows[0].Port != 8443 {
		t.Fatalf("conflict changed database: %+v %v", rows, err)
	}
	same := in
	same.Port = 8443
	if err := s.preflightPort(ctx, old.ID, same, false); err != nil {
		t.Fatal(err)
	}
	disabled := false
	in.Enable = &disabled
	if _, err := s.CreateInbound(ctx, in); err != nil {
		t.Fatal(err)
	}
	if calls != 4 {
		t.Fatalf("unexpected probe count %d", calls)
	}
	s.probePort = func(context.Context, uint, proto.InboundPortProbe) (proto.InboundPortProbeResult, error) {
		return proto.InboundPortProbeResult{}, errors.New("HTTP 404")
	}
	in.Enable = nil
	in.Port = 9443
	if ib, err := s.CreateInbound(ctx, in); err != nil || ib.SyncStatus != "pending" {
		t.Fatalf("deferred apply: %+v, %v", ib, err)
	}
}
