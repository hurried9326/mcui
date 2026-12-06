package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase1ProbeSSRFAndSchemeGuards(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	// H9: ProbeReality must block loopback & metadata IPs
	for _, target := range []string{"127.0.0.1:443", "169.254.169.254:443"} {
		res := ProbeReality(context.Background(), proto.RealityProbeRequest{Target: target, TimeoutMs: 1000})
		if res.OK || !strings.Contains(res.Error, "restricted or private IP") {
			t.Fatalf("ProbeReality(%q) expected SSRF block, got %+v", target, res)
		}
	}

	// H9: ProbeOutbound must reject non-http(s) targetUrl and internal endpoints
	res := ProbeOutbound(context.Background(), proto.OutboundProbeRequest{
		Mode:      "http",
		TargetURL: "file:///etc/passwd",
		Outbound:  json.RawMessage(`{"protocol":"freedom","tag":"direct"}`),
	})
	if res.OK || res.Error == "" {
		t.Fatalf("expected file:// targetUrl to be rejected, got %+v", res)
	}

	res = ProbeOutbound(context.Background(), proto.OutboundProbeRequest{
		Mode:      "http",
		TargetURL: srv.URL,
		Outbound:  json.RawMessage(`{"protocol":"freedom","tag":"direct"}`),
	})
	if res.OK || !strings.Contains(res.Error, "local or internal") && !strings.Contains(res.Error, "restricted or private IP") {
		t.Fatalf("expected loopback direct targetUrl to be blocked, got %+v", res)
	}

	res = ProbeOutbound(context.Background(), proto.OutboundProbeRequest{
		Mode:     "tcp",
		Outbound: json.RawMessage(`{"type":"socks","tag":"s1","server":"127.0.0.1","server_port":1080}`),
	})
	if res.OK || !strings.Contains(res.Error, "restricted or private IP") {
		t.Fatalf("expected loopback outbound proxy endpoint to be blocked, got %+v", res)
	}
}

func TestPhase1AgentRPCMaxBodyAndHopRuleMerge(t *testing.T) {
	// H11: Oversized JSON request body must be rejected by MaxBytesReader
	s := NewServer(core.NewManager(), nil)
	oversized := `{"coreType":"xray","version":"` + strings.Repeat("a", 2<<20) + `"}`
	req := httptest.NewRequest(http.MethodPost, "/v1/cores/install", strings.NewReader(oversized))
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on oversized agent RPC body, got %d", rec.Code)
	}

	// H11: Interval merge combines overlapping/adjacent ranges for same target port
	merged, err := combineHopRules(map[proto.CoreType][]hopRule{
		proto.CoreSingbox: {
			{ports: "10000-20000", port: 443},
			{ports: "15000-25000", port: 443},
			{ports: "25001-30000", port: 443},
		},
	})
	if err != nil {
		t.Fatalf("combineHopRules merge failed: %v", err)
	}
	if len(merged) != 1 || merged[0].ports != "10000-30000" || merged[0].port != 443 {
		t.Fatalf("unexpected merged rules: %+v", merged)
	}

	// Conflict detection across wide ranges without O(65535) loop
	if _, err := combineHopRules(map[proto.CoreType][]hopRule{
		proto.CoreSingbox: {
			{ports: "1-65535", port: 443},
			{ports: "50000-60000", port: 8443},
		},
	}); err == nil {
		t.Fatal("expected conflicting wide hop ranges to be rejected")
	}

	// Segment cap enforcement
	var tooMany []hopRule
	for i := 0; i < maxHopRuleSegments+1; i++ {
		tooMany = append(tooMany, hopRule{ports: fmt.Sprintf("%d", 1000+i), port: 443})
	}
	if _, err := combineHopRules(map[proto.CoreType][]hopRule{proto.CoreSingbox: tooMany}); err == nil {
		t.Fatal("expected segment count limit to be enforced")
	}
}
