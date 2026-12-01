package api

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestNormalizeHopPortRange(t *testing.T) {
	for _, test := range []struct {
		input string
		want  string
		valid bool
	}{
		{input: "443", want: "443", valid: true},
		{input: "20000 - 20100", want: "20000-20100", valid: true},
		{input: "0", valid: false},
		{input: "65536", valid: false},
		{input: "20000-19999", valid: false},
		{input: "1000-2000-3000", valid: false},
	} {
		got, err := normalizeHopPortRange(test.input)
		if (err == nil) != test.valid {
			t.Fatalf("normalizeHopPortRange(%q) error = %v, want valid %t", test.input, err, test.valid)
		}
		if err == nil && got != test.want {
			t.Fatalf("normalizeHopPortRange(%q) = %q, want %q", test.input, got, test.want)
		}
	}
}

func TestHopRulesRequireExplicitManagementAndRejectConflictingTargets(t *testing.T) {
	settings := func(value string) json.RawMessage { return json.RawMessage(value) }
	managed := proto.InboundSpec{
		Tag: "hy2", Protocol: proto.ProtocolHysteria2, Port: 443,
		Settings: settings(`{"hopPorts":"20000-20010,22000","manageHopPorts":true}`),
	}
	rules, err := hopRulesForSpec(proto.DesiredCoreSpec{Inbounds: []proto.InboundSpec{managed}})
	if err != nil {
		t.Fatal(err)
	}
	if len(rules) != 2 || rules[0].port != 443 || rules[1].ports != "22000" {
		t.Fatalf("unexpected managed rules: %+v", rules)
	}

	rules = append(rules, hopRule{ports: "20005", port: 8443})
	if _, err := combineHopRules(map[proto.CoreType][]hopRule{proto.CoreSingbox: rules}); err == nil {
		t.Fatal("expected conflicting Hysteria 2 port mapping to fail")
	}

	unmanaged := proto.InboundSpec{Tag: "hy2", Protocol: proto.ProtocolHysteria2, Port: 443, Settings: settings(`{"hopPorts":"20000-20010"}`)}
	rules, err = hopRulesForSpec(proto.DesiredCoreSpec{Inbounds: []proto.InboundSpec{unmanaged}})
	if err != nil || len(rules) != 0 {
		t.Fatalf("unmanaged hopPorts rules = %+v, error = %v", rules, err)
	}
}
