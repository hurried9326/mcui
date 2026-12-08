package xray

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase3RenderRejectsMalformedOptionalAndStreamJSON(t *testing.T) {
	baseInbound := proto.InboundSpec{
		Tag:      "vless-1",
		Protocol: proto.ProtocolVLESS,
		Port:     443,
		Settings: json.RawMessage(`{"decryption":"none"}`),
	}

	// Malformed streamSettings must return an error instead of dropping TLS/REALITY.
	badStream := baseInbound
	badStream.StreamSettings = json.RawMessage(`{"security":"tls"`)
	if _, _, err := RenderConfigWithCertificateDir(proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{badStream},
	}, 10085, ""); err == nil {
		t.Fatal("expected malformed streamSettings JSON to fail rendering")
	}

	// Malformed sniffing must return an error.
	badSniff := baseInbound
	badSniff.Sniffing = json.RawMessage(`{invalid`)
	if _, _, err := RenderConfigWithCertificateDir(proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{badSniff},
	}, 10085, ""); err == nil {
		t.Fatal("expected malformed sniffing JSON to fail rendering")
	}

	// Malformed optional DNS JSON must return an error.
	if _, _, err := RenderConfigWithCertificateDir(proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{baseInbound},
		DNS:      json.RawMessage(`{"servers":[`),
	}, 10085, ""); err == nil {
		t.Fatal("expected malformed DNS JSON to fail rendering")
	}
}
