package api

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

type fakeCoreDriver struct {
	coreType proto.CoreType
	state    proto.CoreState
}

func (f *fakeCoreDriver) Type() proto.CoreType { return f.coreType }
func (f *fakeCoreDriver) Status() proto.CoreStatus {
	return proto.CoreStatus{CoreType: f.coreType, Installed: true, State: f.state}
}
func (f *fakeCoreDriver) Install(context.Context, proto.InstallCoreRequest) error { return nil }
func (f *fakeCoreDriver) Uninstall(context.Context) error                         { return nil }
func (f *fakeCoreDriver) Start(context.Context) error                             { return nil }
func (f *fakeCoreDriver) Stop(context.Context) error                              { return nil }
func (f *fakeCoreDriver) Restart(context.Context) error                           { return nil }
func (f *fakeCoreDriver) ApplyState(context.Context, proto.DesiredCoreSpec) (proto.ApplyStateResponse, error) {
	return proto.ApplyStateResponse{Applied: true}, nil
}
func (f *fakeCoreDriver) CollectTraffic(context.Context) (map[string]proto.TrafficCounter, map[string]proto.TrafficCounter, error) {
	return nil, nil, nil
}
func (f *fakeCoreDriver) RestoreLKG(context.Context) error { return nil }
func (f *fakeCoreDriver) RecentLogs(int) []string          { return nil }

func TestPhase2IPTablesPortRangeSyntax(t *testing.T) {
	if got := iptablesPortRange("20000-30000"); got != "20000:30000" {
		t.Fatalf("iptablesPortRange(range) = %q, want 20000:30000", got)
	}
	if got := iptablesPortRange("443"); got != "443" {
		t.Fatalf("iptablesPortRange(single) = %q, want 443", got)
	}
}

func TestPhase2PortHopManagerPersistenceAndCoreIsolation(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "port-hops.lkg.json")
	var lastApplied []hopRule
	mgr := NewPortHopManager(statePath)
	mgr.applyFn = func(_ context.Context, rules []hopRule) error {
		lastApplied = append([]hopRule(nil), rules...)
		return nil
	}

	sbSpec := proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{{
			Tag:      "hy2",
			Protocol: proto.ProtocolHysteria2,
			Port:     443,
			Settings: json.RawMessage(`{"hopPorts":"20000-20010","manageHopPorts":true}`),
		}},
	}
	if err := mgr.sync(context.Background(), proto.CoreSingbox, sbSpec); err != nil {
		t.Fatalf("sync sing-box: %v", err)
	}
	if len(lastApplied) != 1 || lastApplied[0].ports != "20000-20010" || lastApplied[0].port != 443 {
		t.Fatalf("unexpected applied rules after sing-box sync: %+v", lastApplied)
	}

	// Syncing xray without hopPorts must NOT erase sing-box's rules.
	if err := mgr.sync(context.Background(), proto.CoreXray, proto.DesiredCoreSpec{CoreType: proto.CoreXray}); err != nil {
		t.Fatalf("sync xray: %v", err)
	}
	if len(lastApplied) != 1 || lastApplied[0].ports != "20000-20010" {
		t.Fatalf("xray sync wiped sing-box port-hop rules: %+v", lastApplied)
	}

	// Stopping sing-box clears active NAT rules while preserving LKG state.
	if err := mgr.SetCoreRunning(context.Background(), proto.CoreSingbox, false); err != nil {
		t.Fatalf("SetCoreRunning(false): %v", err)
	}
	if len(lastApplied) != 0 {
		t.Fatalf("expected active rules cleared on stop, got %+v", lastApplied)
	}

	// Fresh manager on restart restores rules only if sing-box is running.
	restoredMgr := NewPortHopManager(statePath)
	var restored []hopRule
	restoredMgr.applyFn = func(_ context.Context, rules []hopRule) error {
		restored = append([]hopRule(nil), rules...)
		return nil
	}
	cores := core.NewManager(&fakeCoreDriver{coreType: proto.CoreSingbox, state: proto.CoreRunning})
	if err := restoredMgr.Restore(context.Background(), cores); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if len(restored) != 1 || restored[0].ports != "20000-20010" {
		t.Fatalf("Restore did not restore sing-box rules: %+v", restored)
	}

	// Uninstalling sing-box deletes persisted rules as well.
	if err := restoredMgr.ClearCore(context.Background(), proto.CoreSingbox); err != nil {
		t.Fatalf("ClearCore: %v", err)
	}
	if len(restored) != 0 {
		t.Fatalf("expected ClearCore to clear rules, got %+v", restored)
	}
}

func TestPhase2ACMEHTTP01ResponderLifecycle(t *testing.T) {
	// Pick a free loopback port so tests don't require privileged port 80.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()

	resp := newACMEHTTP01Responder(addr)
	defer resp.Close()

	listening, msg := resp.Set("tok_12345678", "tok_12345678.keyauth")
	if !listening {
		t.Fatalf("expected responder to listen on %s, got msg=%q", addr, msg)
	}

	res, err := http.Get("http://" + addr + "/.well-known/acme-challenge/tok_12345678")
	if err != nil {
		t.Fatalf("GET challenge: %v", err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusOK || string(body) != "tok_12345678.keyauth" {
		t.Fatalf("unexpected response: status=%d body=%q", res.StatusCode, string(body))
	}

	resp.Delete("tok_12345678")
	if _, err := http.Get("http://" + addr + "/.well-known/acme-challenge/tok_12345678"); err == nil {
		t.Fatal("expected HTTP-01 listener to stop after last token deleted")
	}
}
