package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/hurried9326/mcui/internal/agent/core"
)

func TestPhase4ExtractWireguardPeersAndDeleteCertificate(t *testing.T) {
	var wg map[string]any
	_ = json.Unmarshal([]byte(`{
		"type": "wireguard",
		"peers": [{"address": "1.2.3.4", "port": 51820}]
	}`), &wg)
	host, port, _, _, _, _, _ := extractOutboundEndpoint(wg, "wireguard")
	if host != "1.2.3.4" || port != 51820 {
		t.Fatalf("unexpected wireguard peer extraction: host=%q port=%d", host, port)
	}

	certDir := t.TempDir()
	id := "b14e85ef-70b6-42ec-89ab-a96ee7366542"
	target := filepath.Join(certDir, id)
	if err := os.MkdirAll(target, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(target, "fullchain.pem"), []byte("cert"), 0o600); err != nil {
		t.Fatal(err)
	}

	srv := NewServer(core.NewManager(), nil, SelfUpdateConfig{CertificateDir: certDir})
	req := httptest.NewRequest(http.MethodDelete, "/v1/certificates/"+id, nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE /v1/certificates/%s = %d: %s", id, rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("expected certificate directory removed, err=%v", err)
	}
}
