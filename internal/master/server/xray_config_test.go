package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/tunnel"
)

func TestNodeXrayConfigEndpoints(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "adminpass")
	gdb, err := db.Open(filepath.Join(t.TempDir(), "master.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := gdb.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	srv, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{BinDir: t.TempDir()})
	if err != nil {
		t.Fatalf("server.New: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	code, loginEnv := doAdminJSON[map[string]any](t, http.MethodPost, ts.URL+"/api/auth/login", "", map[string]string{
		"username": "admin",
		"password": "adminpass",
	})
	if code != http.StatusOK || !loginEnv.Success {
		t.Fatalf("login failed: HTTP %d %+v", code, loginEnv)
	}
	token := loginEnv.Obj["token"].(string)

	code, nodeEnv := doAdminJSON[service.NodeWithEnroll](t, http.MethodPost, ts.URL+"/api/nodes", token, service.CreateNodeInput{
		Name:       "sg-01",
		PublicHost: "sg.example.com",
	})
	if code != http.StatusCreated || !nodeEnv.Success {
		t.Fatalf("create node failed: HTTP %d %+v", code, nodeEnv)
	}
	endpoint := fmt.Sprintf("%s/api/nodes/%d/xray-config", ts.URL, nodeEnv.Obj.Node.ID)

	// Unauthenticated GET must fail
	code, _ = doAdminJSON[service.NodeXrayConfigView](t, http.MethodGet, endpoint, "", nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", code)
	}

	// Default config
	code, getEnv := doAdminJSON[service.NodeXrayConfigView](t, http.MethodGet, endpoint, token, nil)
	if code != http.StatusOK || !getEnv.Success || !getEnv.Obj.IsDefault {
		t.Fatalf("unexpected GET default: HTTP %d %+v", code, getEnv)
	}

	// Invalid PUT rejected with 400
	code, badEnv := doAdminJSON[service.NodeXrayConfigView](t, http.MethodPut, endpoint, token, service.NodeXrayConfigInput{
		Outbounds: json.RawMessage(`[{"tag":"direct","protocol":"freedom"}]`),
		Routing:   json.RawMessage(`{"domainStrategy":"AsIs","rules":[{"type":"field","ip":["geoip:private"],"outboundTag":"nonexistent"}]}`),
	})
	if code != http.StatusBadRequest || badEnv.Success {
		t.Fatalf("expected 400 for invalid routing, got HTTP %d %+v", code, badEnv)
	}

	// Valid PUT succeeds (including 3x-ui parity fields: enabled, comment, dns, fakedns, observatory)
	code, putEnv := doAdminJSON[service.NodeXrayConfigView](t, http.MethodPut, endpoint, token, service.NodeXrayConfigInput{
		Outbounds:   json.RawMessage(`[{"tag":"direct","protocol":"freedom","settings":{}},{"tag":"blocked","protocol":"blackhole","settings":{}}]`),
		Routing:     json.RawMessage(`{"domainStrategy":"IPIfNonMatch","rules":[{"type":"field","enabled":false,"comment":"bt block","protocol":["bittorrent"],"outboundTag":"blocked"}]}`),
		DNS:         json.RawMessage(`{"tag":"dns_inbound","queryStrategy":"UseIP","servers":["1.1.1.1"]}`),
		FakeDNS:     json.RawMessage(`[{"ipPool":"198.18.0.0/15","poolSize":65535}]`),
		Observatory: json.RawMessage(`{"subjectSelector":["direct"],"probeInterval":"1m"}`),
	})
	if code != http.StatusOK || !putEnv.Success || putEnv.Obj.IsDefault {
		t.Fatalf("unexpected PUT response: HTTP %d %+v", code, putEnv)
	}
	if len(putEnv.Obj.DNS) == 0 || len(putEnv.Obj.FakeDNS) == 0 || len(putEnv.Obj.Observatory) == 0 {
		t.Fatalf("expected dns/fakedns/observatory in PUT response: %+v", putEnv.Obj)
	}

	code, customGetEnv := doAdminJSON[service.NodeXrayConfigView](t, http.MethodGet, endpoint, token, nil)
	if code != http.StatusOK || !customGetEnv.Success || len(customGetEnv.Obj.DNS) == 0 {
		t.Fatalf("expected persisted dns on GET: HTTP %d %+v", code, customGetEnv)
	}

	// Reset DELETE restores default
	code, delEnv := doAdminJSON[service.NodeXrayConfigView](t, http.MethodDelete, endpoint, token, nil)
	if code != http.StatusOK || !delEnv.Success || !delEnv.Obj.IsDefault {
		t.Fatalf("unexpected DELETE response: HTTP %d %+v", code, delEnv)
	}
}
