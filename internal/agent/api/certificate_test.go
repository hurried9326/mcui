package api_test

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/hurried9326/mcui/internal/agent/api"
	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestDeployCertificateWritesKeypairWithRestrictedPermissions(t *testing.T) {
	root := t.TempDir()
	srv := api.NewServer(core.NewManager(), nil, api.SelfUpdateConfig{CertificateDir: root})
	certPEM, keyPEM := testCertificatePair(t)
	id := "b14e85ef-70b6-42ec-89ab-a96ee7366542"
	for _, pair := range [][2]string{{certPEM, keyPEM}, {certPEM, keyPEM}} {
		body, err := json.Marshal(proto.DeployCertificateRequest{ID: id, CertificatePEM: pair[0], PrivateKeyPEM: pair[1]})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPut, "/v1/certificates/"+id, bytes.NewReader(body))
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("deploy certificate status=%d body=%s", rec.Code, rec.Body.String())
		}
	}
	keyPath := filepath.Join(root, id, "privkey.pem")
	if _, err := os.Stat(filepath.Join(root, id, "fullchain.pem")); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("private key mode = %o, want 600", info.Mode().Perm())
	}
}

func TestDeployCertificateRejectsMismatchedKey(t *testing.T) {
	root := t.TempDir()
	srv := api.NewServer(core.NewManager(), nil, api.SelfUpdateConfig{CertificateDir: root})
	certPEM, _ := testCertificatePair(t)
	_, otherKey := testCertificatePair(t)
	body, _ := json.Marshal(proto.DeployCertificateRequest{ID: "b14e85ef-70b6-42ec-89ab-a96ee7366542", CertificatePEM: certPEM, PrivateKeyPEM: otherKey})
	req := httptest.NewRequest(http.MethodPut, "/v1/certificates/b14e85ef-70b6-42ec-89ab-a96ee7366542", bytes.NewReader(body))
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d, want 400", rec.Code)
	}
}

func testCertificatePair(t *testing.T) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serial, err := rand.Int(rand.Reader, big.NewInt(1<<60))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	der, err := x509.CreateCertificate(rand.Reader, &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "node.example.com"},
		DNSNames:     []string{"node.example.com"},
		NotBefore:    now.Add(-time.Hour), NotAfter: now.Add(24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}, &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "node.example.com"}, DNSNames: []string{"node.example.com"}, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})), string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}))
}
