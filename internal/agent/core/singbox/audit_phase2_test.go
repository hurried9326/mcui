package singbox

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase2SafeCredentialRollbackForSpecWithSelfSignedCert(t *testing.T) {
	dataDir := t.TempDir()
	drv := NewDriver(dataDir)
	opts := drv.renderOptsLocked()

	spec := proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{{
			Tag:            "hy2-self",
			Protocol:       proto.ProtocolHysteria2,
			Listen:         "0.0.0.0",
			Port:           8443,
			StreamSettings: json.RawMessage(`{"network":"udp","security":"tls","tlsSettings":{"selfSigned":true,"serverName":"example.com"}}`),
			Users:          []proto.InboundUserSpec{{Email: "u1", Password: "secret"}},
		}},
	}
	oldRaw, _, err := RenderConfig(spec, opts)
	if err != nil {
		t.Fatalf("RenderConfig: %v", err)
	}
	if !safeCredentialRollbackForSpec(oldRaw, spec, opts.CertDir, opts.ManagedCertDir) {
		t.Fatal("expected safeCredentialRollbackForSpec with certDir to return true for self-signed TLS")
	}
}
