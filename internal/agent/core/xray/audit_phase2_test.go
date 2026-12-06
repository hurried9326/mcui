package xray

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase2SafeCredentialRollbackForSpecWithManagedCert(t *testing.T) {
	dataDir := t.TempDir()
	certID := "11111111-1111-4111-8111-111111111111"
	certDir := filepath.Join(dataDir, "certificates", certID)
	if err := os.MkdirAll(certDir, 0o700); err != nil {
		t.Fatal(err)
	}

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := x509.Certificate{
		SerialNumber: big.NewInt(1),
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(certDir, "fullchain.pem"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(certDir, "privkey.pem"), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}

	drv := NewDriver(dataDir)
	spec := proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{{
			Tag:            "vless-tls",
			Protocol:       proto.ProtocolVLESS,
			Listen:         "0.0.0.0",
			Port:           443,
			Settings:       json.RawMessage(`{"decryption":"none"}`),
			StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"managedCertificateId":"` + certID + `"}}`),
			Users:          []proto.InboundUserSpec{{Email: "u1", UUID: "22222222-2222-4222-8222-222222222222"}},
		}},
	}
	oldRaw, _, err := RenderConfigWithCertificateDir(spec, 10085, drv.managedCertDir())
	if err != nil {
		t.Fatalf("RenderConfigWithCertificateDir: %v", err)
	}
	if !safeCredentialRollbackForSpec(oldRaw, spec, drv.managedCertDir()) {
		t.Fatal("expected safeCredentialRollbackForSpec with managedCertDir to return true")
	}
}
