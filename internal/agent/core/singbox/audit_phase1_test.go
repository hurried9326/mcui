package singbox

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase1SingboxSecurityGuards(t *testing.T) {
	// H5: Agent sing-box driver requires HTTPS for archive downloads
	d := NewDriver(t.TempDir())
	if err := d.Install(context.Background(), proto.InstallCoreRequest{
		CoreType:   proto.CoreSingbox,
		Version:    "v1.14.6",
		ArchiveURL: "http://github.com/SagerNet/sing-box/releases/download/v1.14.6/sing-box.tar.gz",
		SHA256:     strings.Repeat("a", 64),
	}); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("expected non-HTTPS download URL to be rejected, got: %v", err)
	}

	// H6: Duplicate inbound tags must be rejected
	if _, _, err := RenderConfig(proto.DesiredCoreSpec{
		Inbounds: []proto.InboundSpec{
			{Tag: "sb-dup", Protocol: proto.ProtocolVLESS, Port: 10001},
			{Tag: "sb-dup", Protocol: proto.ProtocolVLESS, Port: 10002},
		},
	}, RenderOptions{}); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("expected duplicate inbound tag to be rejected, got: %v", err)
	}

	// H7: Legacy AEAD Shadowsocks must be skipped when zero active clients remain
	raw, _, err := RenderConfig(proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{
			{
				Tag:      "ss-legacy-aead",
				Protocol: proto.ProtocolShadowsocks,
				Port:     8388,
				Settings: json.RawMessage(`{"method":"aes-256-gcm","password":"legacy-server-password"}`),
			},
			{
				Tag:      "ss-chacha-legacy",
				Protocol: proto.ProtocolShadowsocks,
				Port:     8389,
				Settings: json.RawMessage(`{"method":"chacha20-ietf-poly1305","password":"legacy-server-password"}`),
			},
		},
	}, RenderOptions{})
	if err != nil {
		t.Fatalf("RenderConfig legacy AEAD empty users failed: %v", err)
	}
	var cfg FullConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Inbounds) != 0 {
		t.Fatalf("expected legacy AEAD shadowsocks with 0 users to be skipped, got %d inbounds", len(cfg.Inbounds))
	}

	// H8: Arbitrary cert path, masquerade file://, and unsafe rule_set must be rejected
	if _, _, err := RenderConfig(proto.DesiredCoreSpec{
		Inbounds: []proto.InboundSpec{{
			Tag:            "bad-cert",
			Protocol:       proto.ProtocolAnyTLS,
			Port:           10443,
			StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"certificatePath":"/etc/passwd","keyPath":"/etc/shadow"}}`),
		}},
	}, RenderOptions{CertDir: t.TempDir()}); err == nil {
		t.Fatal("expected arbitrary certificatePath to be rejected")
	}

	for _, badMasq := range []string{
		`{"masquerade":"file:///etc/passwd"}`,
		`{"masquerade":{"type":"file","directory":"/etc"}}`,
		`{"masquerade":{"type":"proxy","url":"http://169.254.169.254/latest"}}`,
	} {
		if _, _, err := RenderConfig(proto.DesiredCoreSpec{
			Inbounds: []proto.InboundSpec{{
				Tag:            "bad-masq",
				Protocol:       proto.ProtocolHysteria2,
				Port:           10444,
				Settings:       json.RawMessage(badMasq),
				StreamSettings: json.RawMessage(`{"network":"udp","security":"tls","tlsSettings":{"selfSigned":true}}`),
			}},
		}, RenderOptions{CertDir: t.TempDir()}); err == nil {
			t.Fatalf("expected unsafe masquerade %s to be rejected", badMasq)
		}
	}

	for _, badRuleSet := range []string{
		`[{"type":"local","tag":"rs","path":"/etc/passwd"}]`,
		`[{"type":"remote","tag":"rs","url":"http://example.org/rs.srs"}]`,
		`[{"type":"remote","tag":"rs","url":"https://127.0.0.1/rs.srs"}]`,
	} {
		if _, _, err := RenderConfig(proto.DesiredCoreSpec{
			RuleSet: json.RawMessage(badRuleSet),
		}, RenderOptions{}); err == nil {
			t.Fatalf("expected unsafe rule_set %s to be rejected", badRuleSet)
		}
	}
}
