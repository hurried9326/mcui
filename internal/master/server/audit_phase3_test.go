package server_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
)

func setupPhase3TestServer(t *testing.T) (*server.Server, *gorm.DB, http.Handler, string, string) {
	t.Helper()
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin123")
	dir := t.TempDir()
	gdb, err := db.Open(filepath.Join(dir, "master.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })

	srv, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{
		BinDir:         dir,
		DataDir:        dir,
		TrustedProxies: []string{"127.0.0.1/32"},
	})
	if err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()

	loginReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"username":"admin","password":"admin123"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	h.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", loginRec.Code, loginRec.Body.String())
	}
	var loginEnv struct {
		Obj struct {
			Token string `json:"token"`
		} `json:"obj"`
	}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginEnv)
	return srv, gdb, h, loginEnv.Obj.Token, dir
}

func TestListHostRulesAcrossInbounds(t *testing.T) {
	_, gdb, h, _, _ := setupPhase3TestServer(t)
	ts := httptest.NewServer(h)
	defer ts.Close()
	token, err := service.NewAPITokenService(gdb).Create(service.CreateAPITokenInput{Name: "reader", Scope: service.TokenScopeReadonly})
	if err != nil {
		t.Fatal(err)
	}
	rules := []model.InboundHostRule{
		{InboundID: 1, Address: "first.example.org", SortOrder: 2},
		{InboundID: 2, Address: "second.example.org", SortOrder: 1},
	}
	if err := gdb.Create(&rules).Error; err != nil {
		t.Fatal(err)
	}
	list := func(path, auth string, status int) []model.InboundHostRule {
		t.Helper()
		code, env := doAdminJSON[[]model.InboundHostRule](t, http.MethodGet, ts.URL+path, auth, nil)
		if code != status {
			t.Fatalf("GET %s returned %d, want %d", path, code, status)
		}
		return env.Obj
	}
	list("/api/host-rules", "", http.StatusUnauthorized)
	list("/api/inbounds/0/host-rules", token.Plaintext, http.StatusBadRequest)
	all := list("/api/host-rules", token.Plaintext, http.StatusOK)
	if len(all) != 2 || all[0].InboundID != 2 || all[1].InboundID != 1 {
		t.Fatalf("unexpected Host rule order: %+v", all)
	}
	one := list("/api/inbounds/1/host-rules", token.Plaintext, http.StatusOK)
	if len(one) != 1 || one[0].ID != rules[0].ID {
		t.Fatalf("unexpected per-inbound Host rules: %+v", one)
	}
}

func TestPhase3ReadonlyTokenRedactionAndLinksForbidden(t *testing.T) {
	_, gdb, h, adminTok, _ := setupPhase3TestServer(t)

	// Create node, inbound with REALITY private key, and client with UUID/password.
	reqNode := httptest.NewRequest(http.MethodPost, "/api/nodes", strings.NewReader(`{"name":"n1","publicHost":"1.2.3.4"}`))
	reqNode.Header.Set("Content-Type", "application/json")
	reqNode.Header.Set("Authorization", "Bearer "+adminTok)
	recNode := httptest.NewRecorder()
	h.ServeHTTP(recNode, reqNode)
	if recNode.Code != http.StatusCreated {
		t.Fatalf("create node failed: %d %s", recNode.Code, recNode.Body.String())
	}
	var nodeEnv proto.APIEnvelope[struct {
		Node struct {
			ID uint `json:"id"`
		} `json:"node"`
	}]
	_ = json.Unmarshal(recNode.Body.Bytes(), &nodeEnv)
	nodeID := nodeEnv.Obj.Node.ID
	if err := gdb.Create(&model.NodeCore{
		NodeID:           nodeID,
		CoreType:         proto.CoreXray,
		Installed:        true,
		InstalledVersion: "v26.10.31",
		State:            proto.CoreStopped,
	}).Error; err != nil {
		t.Fatal(err)
	}

	inboundPayload := fmt.Sprintf(`{
		"nodeId": %d,
		"coreType": "xray",
		"remark": "vless-reality",
		"enable": true,
		"port": 443,
		"protocol": "vless",
		"settings": {"decryption":"secret-decryption-key"},
		"streamSettings": {"network":"tcp","security":"reality","realitySettings":{"privateKey":"super-secret-reality-privkey","shortIds":["0123"]}}
	}`, nodeID)
	reqIb := httptest.NewRequest(http.MethodPost, "/api/inbounds", strings.NewReader(inboundPayload))
	reqIb.Header.Set("Content-Type", "application/json")
	reqIb.Header.Set("Authorization", "Bearer "+adminTok)
	recIb := httptest.NewRecorder()
	h.ServeHTTP(recIb, reqIb)
	if recIb.Code != http.StatusCreated {
		t.Fatalf("create inbound failed: %d %s", recIb.Code, recIb.Body.String())
	}
	var ibEnv proto.APIEnvelope[struct {
		ID uint `json:"id"`
	}]
	_ = json.Unmarshal(recIb.Body.Bytes(), &ibEnv)

	clientPayload := fmt.Sprintf(`{
		"email": "alice@example.com",
		"uuid": "11111111-2222-3333-4444-555555555555",
		"password": "super-secret-client-password",
		"enable": true,
		"inboundIds": [%d]
	}`, ibEnv.Obj.ID)
	reqCl := httptest.NewRequest(http.MethodPost, "/api/clients", strings.NewReader(clientPayload))
	reqCl.Header.Set("Content-Type", "application/json")
	reqCl.Header.Set("Authorization", "Bearer "+adminTok)
	recCl := httptest.NewRecorder()
	h.ServeHTTP(recCl, reqCl)
	if recCl.Code != http.StatusCreated {
		t.Fatalf("create client failed: %d %s", recCl.Code, recCl.Body.String())
	}
	var clEnv proto.APIEnvelope[struct {
		ID uint `json:"id"`
	}]
	_ = json.Unmarshal(recCl.Body.Bytes(), &clEnv)

	// Create readonly token.
	tokReq := httptest.NewRequest(http.MethodPost, "/api/tokens", strings.NewReader(`{"name":"ro","scope":"readonly"}`))
	tokReq.Header.Set("Content-Type", "application/json")
	tokReq.Header.Set("Authorization", "Bearer "+adminTok)
	tokRec := httptest.NewRecorder()
	h.ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusCreated {
		t.Fatalf("create token failed: %d %s", tokRec.Code, tokRec.Body.String())
	}
	var tokEnv proto.APIEnvelope[service.CreatedAPIToken]
	_ = json.Unmarshal(tokRec.Body.Bytes(), &tokEnv)
	roTok := tokEnv.Obj.Plaintext

	// /api/clients/{id}/links must reject readonly token with 403.
	linksReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/clients/%d/links", clEnv.Obj.ID), nil)
	linksReq.Header.Set("Authorization", "Bearer "+roTok)
	linksRec := httptest.NewRecorder()
	h.ServeHTTP(linksRec, linksReq)
	if linksRec.Code != http.StatusForbidden {
		t.Fatalf("GET /api/clients/{id}/links with readonly token returned %d, want 403", linksRec.Code)
	}

	// /api/clients must redact UUID, password, and subId for readonly token.
	clListReq := httptest.NewRequest(http.MethodGet, "/api/clients", nil)
	clListReq.Header.Set("Authorization", "Bearer "+roTok)
	clListRec := httptest.NewRecorder()
	h.ServeHTTP(clListRec, clListReq)
	if clListRec.Code != http.StatusOK {
		t.Fatalf("GET /api/clients failed: %d", clListRec.Code)
	}
	if strings.Contains(clListRec.Body.String(), "super-secret-client-password") ||
		strings.Contains(clListRec.Body.String(), "11111111-2222-3333-4444-555555555555") {
		t.Fatalf("readonly /api/clients leaked plaintext credentials: %s", clListRec.Body.String())
	}

	// /api/inbounds must redact privateKey and decryption key for readonly token.
	ibListReq := httptest.NewRequest(http.MethodGet, "/api/inbounds", nil)
	ibListReq.Header.Set("Authorization", "Bearer "+roTok)
	ibListRec := httptest.NewRecorder()
	h.ServeHTTP(ibListRec, ibListReq)
	if ibListRec.Code != http.StatusOK {
		t.Fatalf("GET /api/inbounds failed: %d", ibListRec.Code)
	}
	if strings.Contains(ibListRec.Body.String(), "super-secret-reality-privkey") ||
		strings.Contains(ibListRec.Body.String(), "secret-decryption-key") {
		t.Fatalf("readonly /api/inbounds leaked private keys: %s", ibListRec.Body.String())
	}

	// Set node xray outbound with secret password and verify readonly redaction on /api/nodes/{id}/xray-config.
	xrayPayload := `{
		"outbounds": [{"tag":"proxy","protocol":"trojan","settings":{"servers":[{"address":"1.1.1.1","port":443,"password":"outbound-secret-password"}]}}],
		"routing": {"domainStrategy":"AsIs","rules":[]}
	}`
	reqXrayPut := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/nodes/%d/xray-config", nodeID), strings.NewReader(xrayPayload))
	reqXrayPut.Header.Set("Content-Type", "application/json")
	reqXrayPut.Header.Set("Authorization", "Bearer "+adminTok)
	recXrayPut := httptest.NewRecorder()
	h.ServeHTTP(recXrayPut, reqXrayPut)
	if recXrayPut.Code != http.StatusOK {
		t.Fatalf("PUT xray-config failed: %d %s", recXrayPut.Code, recXrayPut.Body.String())
	}
	reqXrayGet := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/nodes/%d/xray-config", nodeID), nil)
	reqXrayGet.Header.Set("Authorization", "Bearer "+roTok)
	recXrayGet := httptest.NewRecorder()
	h.ServeHTTP(recXrayGet, reqXrayGet)
	if recXrayGet.Code != http.StatusOK {
		t.Fatalf("GET xray-config failed: %d", recXrayGet.Code)
	}
	if strings.Contains(recXrayGet.Body.String(), "outbound-secret-password") {
		t.Fatalf("readonly /api/nodes/{id}/xray-config leaked outbound password: %s", recXrayGet.Body.String())
	}

	// Verify audit logs were recorded for node/inbound/client creation.
	alReq := httptest.NewRequest(http.MethodGet, "/api/audit-logs?limit=20", nil)
	alReq.Header.Set("Authorization", "Bearer "+roTok)
	alRec := httptest.NewRecorder()
	h.ServeHTTP(alRec, alReq)
	if alRec.Code != http.StatusOK {
		t.Fatalf("GET /api/audit-logs failed: %d", alRec.Code)
	}
	for _, action := range []string{"node.create", "inbound.create", "client.create"} {
		if !strings.Contains(alRec.Body.String(), action) {
			t.Fatalf("expected audit log action %q in %s", action, alRec.Body.String())
		}
	}
}

func TestPhase3EnrollRateLimitInstallScriptSHA256AndHeaders(t *testing.T) {
	srv, _, h, _, dir := setupPhase3TestServer(t)

	// Place dummy agent binary in BinDir and verify /install-agent.sh + .sha256.
	agentBytes := []byte("dummy-agent-binary-content")
	sum := sha256.Sum256(agentBytes)
	expectedHex := hex.EncodeToString(sum[:])
	if err := os.WriteFile(filepath.Join(dir, "mcui-agent-linux-amd64"), agentBytes, 0o755); err != nil {
		t.Fatal(err)
	}

	scriptReq := httptest.NewRequest(http.MethodGet, "/install-agent.sh", nil)
	scriptReq.Host = "panel.example.com"
	scriptReq.RemoteAddr = "127.0.0.1:12345"
	scriptReq.Header.Set("X-Forwarded-Proto", "https")
	scriptRec := httptest.NewRecorder()
	h.ServeHTTP(scriptRec, scriptReq)
	if scriptRec.Code != http.StatusOK {
		t.Fatalf("/install-agent.sh returned %d", scriptRec.Code)
	}
	if !strings.Contains(scriptRec.Body.String(), expectedHex) {
		t.Fatalf("/install-agent.sh did not embed expected SHA-256 %s", expectedHex)
	}
	if hsts := scriptRec.Header().Get("Strict-Transport-Security"); hsts == "" {
		t.Fatal("expected Strict-Transport-Security header on HTTPS request")
	}

	shaReq := httptest.NewRequest(http.MethodGet, "/dl/mcui-agent-linux-amd64.sha256", nil)
	shaRec := httptest.NewRecorder()
	h.ServeHTTP(shaRec, shaReq)
	if shaRec.Code != http.StatusOK || !strings.Contains(shaRec.Body.String(), expectedHex) {
		t.Fatalf("/dl/mcui-agent-linux-amd64.sha256 unexpected response: %d %s", shaRec.Code, shaRec.Body.String())
	}

	// Verify SubscriptionHandler sets X-Frame-Options: DENY.
	subReq := httptest.NewRequest(http.MethodGet, "/sub/nonexistent", nil)
	subRec := httptest.NewRecorder()
	srv.SubscriptionHandler().ServeHTTP(subRec, subReq)
	if subRec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("SubscriptionHandler missing X-Frame-Options: DENY, got %q", subRec.Header().Get("X-Frame-Options"))
	}

	// Verify /api/agent/enroll rate-limits after 20 attempts per minute from same IP.
	for i := 0; i < 20; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/agent/enroll", strings.NewReader(`{"enrollToken":"bad"}`))
		req.RemoteAddr = "198.51.100.10:5000"
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			t.Fatalf("enroll rate limited prematurely at attempt %d", i+1)
		}
	}
	req21 := httptest.NewRequest(http.MethodPost, "/api/agent/enroll", strings.NewReader(`{"enrollToken":"bad"}`))
	req21.RemoteAddr = "198.51.100.10:5000"
	req21.Header.Set("Content-Type", "application/json")
	rec21 := httptest.NewRecorder()
	h.ServeHTTP(rec21, req21)
	if rec21.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 21st enroll attempt, got %d", rec21.Code)
	}
}
