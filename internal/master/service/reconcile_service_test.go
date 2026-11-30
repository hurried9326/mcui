package service

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestConfirmAppliedRequiresAgentConfirmation(t *testing.T) {
	if err := confirmApplied(proto.ApplyStateResponse{}); err == nil {
		t.Fatal("zero-value response should not be reported as synchronized")
	}
	if err := confirmApplied(proto.ApplyStateResponse{Applied: true}); err != nil {
		t.Fatalf("confirmed response was rejected: %v", err)
	}
}

func TestXrayConfigRequiresNewAgentOnlyForCustomSettings(t *testing.T) {
	defaultOutbounds, defaultRouting := defaultXrayConfigRaw()
	if xrayConfigRequiresNewAgent(proto.DesiredCoreSpec{Outbounds: defaultOutbounds, Routing: defaultRouting}) {
		t.Fatal("default Xray config should remain compatible with older agents")
	}
	if !xrayConfigRequiresNewAgent(proto.DesiredCoreSpec{Outbounds: json.RawMessage(`[{"tag":"custom","protocol":"freedom"}]`)}) {
		t.Fatal("custom Xray outbound should require a newer agent")
	}
	if !xrayConfigRequiresNewAgent(proto.DesiredCoreSpec{DNS: json.RawMessage(`{}`)}) {
		t.Fatal("advanced Xray config should require a newer agent")
	}
}

func TestAgentVersionAtLeast(t *testing.T) {
	for _, tc := range []struct {
		version string
		want    bool
	}{
		{version: "v1.0.0", want: false},
		{version: "v1.1.0-alpha", want: true},
		{version: "v1.1.0-alpha.1", want: true},
		{version: "v1.1.0", want: true},
		{version: "dev", want: false},
	} {
		if got := agentVersionAtLeast(tc.version, "v1.1.0-alpha"); got != tc.want {
			t.Errorf("agentVersionAtLeast(%q) = %v, want %v", tc.version, got, tc.want)
		}
	}
}
