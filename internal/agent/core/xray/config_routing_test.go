package xray

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestRenderConfigDefaultAndCustomRouting(t *testing.T) {
	baseSpec := proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{
			{
				Tag:      "ib-1",
				Protocol: proto.ProtocolVLESS,
				Port:     443,
				Users:    []proto.InboundUserSpec{{Email: "alice@example.com", UUID: "01234567-89ab-cdef-0123-456789abcdef"}},
			},
		},
	}

	rawDefault, hashDefault, err := RenderConfig(baseSpec, 12345)
	if err != nil {
		t.Fatalf("RenderConfig default: %v", err)
	}
	var cfgDefault FullConfig
	if err := json.Unmarshal(rawDefault, &cfgDefault); err != nil {
		t.Fatalf("unmarshal default: %v", err)
	}
	if len(cfgDefault.Outbounds) != 2 || cfgDefault.Outbounds[0]["tag"] != "direct" || cfgDefault.Outbounds[1]["tag"] != "blocked" {
		t.Fatalf("unexpected default outbounds: %+v", cfgDefault.Outbounds)
	}
	defaultRules, ok := cfgDefault.Routing["rules"].([]any)
	if !ok || len(defaultRules) != 2 {
		t.Fatalf("unexpected default routing rules: %+v", cfgDefault.Routing["rules"])
	}
	firstRule := defaultRules[0].(map[string]any)
	if firstRule["outboundTag"] != "mcui-api" {
		t.Fatalf("first rule must route mcui-api, got %+v", firstRule)
	}

	customSpec := baseSpec
	customSpec.Outbounds = json.RawMessage(`[
		{"tag":"relay-hk","protocol":"vless","settings":{"vnext":[{"address":"hk.example.com","port":443,"users":[{"id":"01234567-89ab-cdef-0123-456789abcdef","encryption":"none"}]}]}},
		{"tag":"direct","protocol":"freedom","settings":{}},
		{"tag":"blocked","protocol":"blackhole","settings":{}}
	]`)
	customSpec.Routing = json.RawMessage(`{
		"domainStrategy":"IPIfNonMatch",
		"rules":[
			{"type":"field","domain":["geosite:openai"],"outboundTag":"relay-hk"},
			{"type":"field","ip":["geoip:private"],"outboundTag":"blocked"}
		]
	}`)

	rawCustom, hashCustom, err := RenderConfig(customSpec, 12345)
	if err != nil {
		t.Fatalf("RenderConfig custom: %v", err)
	}
	if hashCustom == hashDefault {
		t.Fatal("expected custom routing/outbounds to change config hash")
	}

	var cfgCustom FullConfig
	if err := json.Unmarshal(rawCustom, &cfgCustom); err != nil {
		t.Fatalf("unmarshal custom: %v", err)
	}
	if len(cfgCustom.Outbounds) != 3 || cfgCustom.Outbounds[0]["tag"] != "relay-hk" {
		t.Fatalf("unexpected custom outbounds: %+v", cfgCustom.Outbounds)
	}
	if cfgCustom.Routing["domainStrategy"] != "IPIfNonMatch" {
		t.Fatalf("unexpected domainStrategy: %v", cfgCustom.Routing["domainStrategy"])
	}
	rules := cfgCustom.Routing["rules"].([]any)
	if len(rules) != 3 {
		t.Fatalf("expected 3 rules (mcui-api + 2 user rules), got %d", len(rules))
	}
	if rules[0].(map[string]any)["outboundTag"] != "mcui-api" {
		t.Fatalf("mcui-api rule must be prepended first, got %+v", rules[0])
	}
	if rules[1].(map[string]any)["outboundTag"] != "relay-hk" {
		t.Fatalf("unexpected second rule: %+v", rules[1])
	}
}

func TestRenderConfigResolvesManagedCertificate(t *testing.T) {
	root := t.TempDir()
	id := "b14e85ef-70b6-42ec-89ab-a96ee7366542"
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"fullchain.pem", "privkey.pem"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("test"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	spec := proto.DesiredCoreSpec{Inbounds: []proto.InboundSpec{{
		Tag: "tls", Protocol: proto.ProtocolVLESS, Port: 443,
		StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"managedCertificateId":"b14e85ef-70b6-42ec-89ab-a96ee7366542"}}`),
	}}}
	raw, _, err := RenderConfigWithCertificateDir(spec, 12345, root)
	if err != nil {
		t.Fatalf("RenderConfigWithCertificateDir: %v", err)
	}
	if !strings.Contains(string(raw), id) || !strings.Contains(string(raw), "fullchain.pem") || !strings.Contains(string(raw), "privkey.pem") {
		t.Fatalf("managed certificate paths not rendered: %s", raw)
	}
}

func TestRenderConfigRejectsReservedAPITag(t *testing.T) {
	baseSpec := proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{{Tag: "ib-1", Protocol: proto.ProtocolVMess, Port: 10000}},
	}

	cases := []struct {
		name      string
		outbounds string
		routing   string
		wantErr   string
	}{
		{
			name:      "reserved outbound tag",
			outbounds: `[{"tag":"mcui-api","protocol":"freedom"}]`,
			wantErr:   "reserved",
		},
		{
			name:      "duplicate outbound tag",
			outbounds: `[{"tag":"direct","protocol":"freedom"},{"tag":"direct","protocol":"blackhole"}]`,
			wantErr:   "duplicate",
		},
		{
			name:      "rule targets mcui-api",
			outbounds: `[{"tag":"direct","protocol":"freedom"}]`,
			routing:   `{"rules":[{"type":"field","ip":["geoip:private"],"outboundTag":"mcui-api"}]}`,
			wantErr:   "mcui-api",
		},
		{
			name:      "rule inboundTag references mcui-api",
			outbounds: `[{"tag":"direct","protocol":"freedom"}]`,
			routing:   `{"rules":[{"type":"field","inboundTag":["mcui-api"],"outboundTag":"direct"}]}`,
			wantErr:   "mcui-api",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			spec := baseSpec
			if tc.outbounds != "" {
				spec.Outbounds = json.RawMessage(tc.outbounds)
			}
			if tc.routing != "" {
				spec.Routing = json.RawMessage(tc.routing)
			}
			_, _, err := RenderConfig(spec, 12345)
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("expected error containing %q, got %v", tc.wantErr, err)
			}
		})
	}
}

func TestCustomRoutingWithRealXray(t *testing.T) {
	bin := os.Getenv("MCUI_TEST_XRAY_BINARY")
	if bin == "" {
		t.Skip("set MCUI_TEST_XRAY_BINARY to validate routing/outbounds with real Xray")
	}
	spec := proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{
			{
				Tag:      "ib-test",
				Protocol: proto.ProtocolVLESS,
				Port:     12349,
				Users:    []proto.InboundUserSpec{{Email: "test@example.com", UUID: "01234567-89ab-cdef-0123-456789abcdef"}},
			},
		},
		Outbounds: json.RawMessage(`[
			{"tag":"direct","protocol":"freedom","settings":{"domainStrategy":"UseIPv4"}},
			{"tag":"relay-socks","protocol":"socks","settings":{"servers":[{"address":"127.0.0.1","port":1080}]}},
			{"tag":"blocked","protocol":"blackhole","settings":{"response":{"type":"http"}}}
		]`),
		Routing: json.RawMessage(`{
			"domainStrategy":"IPIfNonMatch",
			"domainMatcher":"hybrid",
			"rules":[
				{"type":"field","inboundTag":["ib-test"],"domain":["domain:example.com"],"outboundTag":"relay-socks"},
				{"type":"field","ip":["geoip:private"],"outboundTag":"blocked"}
			]
		}`),
	}
	raw, _, err := RenderConfig(spec, 12345)
	if err != nil {
		t.Fatalf("RenderConfig: %v", err)
	}
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(cfgPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "run", "-test", "-config", cfgPath)
	cmd.Env = append(os.Environ(), "XRAY_LOCATION_ASSET="+filepath.Dir(bin))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("real xray rejected routing/outbounds config: %v\n%s", err, out)
	}
}

func TestRenderConfig3xuiParityAndOptionalSections(t *testing.T) {
	spec := proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{
			{
				Tag:      "ib-1",
				Protocol: proto.ProtocolVLESS,
				Port:     443,
				Users:    []proto.InboundUserSpec{{Email: "alice@example.com", UUID: "01234567-89ab-cdef-0123-456789abcdef"}},
			},
		},
		Outbounds: json.RawMessage(`[
			{"tag":"direct","protocol":"freedom","settings":{}},
			{"tag":"blocked","protocol":"blackhole","settings":{}}
		]`),
		Routing: json.RawMessage(`{
			"domainStrategy":"IPIfNonMatch",
			"rules":[
				{"type":"field","enabled":false,"comment":"disabled rule","ip":["geoip:private"],"outboundTag":"blocked"},
				{"type":"field","enabled":true,"comment":"keep me","sourceIP":["10.0.0.0/8"],"vlessRoute":"1000-2000","attrs":{"User-Agent":"Mozilla"},"outboundTag":"direct"}
			]
		}`),
		DNS:              json.RawMessage(`{"tag":"dns_inbound","queryStrategy":"UseIPv4","servers":["1.1.1.1"]}`),
		FakeDNS:          json.RawMessage(`[{"ipPool":"198.18.0.0/15","poolSize":65535}]`),
		Observatory:      json.RawMessage(`{"subjectSelector":["direct"],"probeInterval":"1m"}`),
		BurstObservatory: json.RawMessage(`{"subjectSelector":["direct"],"pingConfig":{"destination":"https://www.google.com/generate_204"}}`),
		Reverse:          json.RawMessage(`{"bridges":[{"tag":"bridge","domain":"test.internal"}]}`),
	}

	raw, _, err := RenderConfig(spec, 12345)
	if err != nil {
		t.Fatalf("RenderConfig: %v", err)
	}
	var cfg FullConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if cfg.DNS == nil || cfg.FakeDNS == nil || cfg.Observatory == nil || cfg.BurstObservatory == nil || cfg.Reverse == nil {
		t.Fatalf("expected optional sections in FullConfig, got dns=%#v fakedns=%#v obs=%#v burst=%#v rev=%#v",
			cfg.DNS, cfg.FakeDNS, cfg.Observatory, cfg.BurstObservatory, cfg.Reverse)
	}

	rules, ok := cfg.Routing["rules"].([]any)
	if !ok || len(rules) != 2 {
		t.Fatalf("expected 2 rendered rules (mcui-api + 1 enabled rule), got %+v", cfg.Routing["rules"])
	}
	userRule := rules[1].(map[string]any)
	if _, hasEnabled := userRule["enabled"]; hasEnabled {
		t.Fatalf("expected 'enabled' metadata key to be stripped, got %+v", userRule)
	}
	if _, hasComment := userRule["comment"]; hasComment {
		t.Fatalf("expected 'comment' metadata key to be stripped, got %+v", userRule)
	}
	if _, hasSourceIP := userRule["sourceIP"]; hasSourceIP {
		t.Fatalf("expected 'sourceIP' to be normalized to 'source', got %+v", userRule)
	}
	src, ok := userRule["source"].([]any)
	if !ok || len(src) != 1 || src[0] != "10.0.0.0/8" {
		t.Fatalf("expected normalized source=[10.0.0.0/8], got %+v", userRule["source"])
	}
	if userRule["vlessRoute"] != "1000-2000" {
		t.Fatalf("expected vlessRoute preserved, got %+v", userRule["vlessRoute"])
	}
}
