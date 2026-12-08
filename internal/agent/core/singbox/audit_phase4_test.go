package singbox

import (
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net"
	"os"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase4SingboxShadowTLSTagsTransportIPSANAndRollback(t *testing.T) {
	// ShadowTLS should only register the inner -ss tag once in v2ray_api.stats.inbounds.
	stSettings := json.RawMessage(`{"method":"2022-blake3-aes-128-gcm","password":"server-key"}`)
	stStream := json.RawMessage(`{"security":"shadowtls","shadowtlsSettings":{"handshakeServer":"gateway.icloud.com"}}`)
	raw, _, err := RenderConfig(proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{{
			Tag:            "ss-st",
			Protocol:       proto.ProtocolShadowsocks,
			Port:           8443,
			Settings:       stSettings,
			StreamSettings: stStream,
			Users:          []proto.InboundUserSpec{{Email: "alice", Password: "pw"}},
		}},
	}, RenderOptions{APIPort: 10085, UseV2RayAPI: true})
	if err != nil {
		t.Fatalf("RenderConfig shadowtls: %v", err)
	}
	var cfg struct {
		Experimental struct {
			V2RayAPI struct {
				Stats struct {
					Inbounds []string `json:"inbounds"`
				} `json:"stats"`
			} `json:"v2ray_api"`
		} `json:"experimental"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Experimental.V2RayAPI.Stats.Inbounds) != 1 || cfg.Experimental.V2RayAPI.Stats.Inbounds[0] != "ss-st-ss" {
		t.Fatalf("expected only [ss-st-ss] in stats.inbounds, got %v", cfg.Experimental.V2RayAPI.Stats.Inbounds)
	}

	// Unsupported transport must return error instead of silent TCP fallback.
	if _, _, err := RenderConfig(proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{{
			Tag:            "vless-xhttp",
			Protocol:       proto.ProtocolVLESS,
			Port:           443,
			StreamSettings: json.RawMessage(`{"network":"xhttp","security":"none"}`),
		}},
	}, RenderOptions{}); err == nil {
		t.Fatal("expected unsupported transport xhttp to fail rendering")
	}

	// Self-signed cert with IP SNI must put IP into IPAddresses SAN.
	certPath, _, err := ensureSelfSignedCert(t.TempDir(), "ip-sni", "203.0.113.10")
	if err != nil {
		t.Fatalf("ensureSelfSignedCert: %v", err)
	}
	certBytes, _ := os.ReadFile(certPath)
	blk, _ := pem.Decode(certBytes)
	parsed, err := x509.ParseCertificate(blk.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(parsed.IPAddresses) != 1 || !parsed.IPAddresses[0].Equal(net.ParseIP("203.0.113.10")) || len(parsed.DNSNames) != 0 {
		t.Fatalf("expected IP SAN [203.0.113.10] and empty DNSNames, got ips=%v dns=%v", parsed.IPAddresses, parsed.DNSNames)
	}

	// safeCredentialRollback must handle slices safely and reject REALITY private_key changes.
	oldCfg := []byte(`{"inbounds":[{"tag":"v1","type":"vless","listen":"0.0.0.0","listen_port":443,"tls":{"reality":{"private_key":"old-key","short_id":["aa"]}}}]}`)
	newCfg := []byte(`{"inbounds":[{"tag":"v1","type":"vless","listen":"0.0.0.0","listen_port":443,"tls":{"reality":{"private_key":"new-key","short_id":["aa"]}}}]}`)
	if safeCredentialRollback(oldCfg, newCfg) {
		t.Fatal("expected REALITY private_key rotation to disallow rollback")
	}
}
