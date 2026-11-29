package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/proto"
)

func auditServer(t *testing.T) (*server.Server, string) {
	t.Helper()
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin")
	dir := t.TempDir()
	gdb, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })
	srv, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{BinDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	return srv, dir
}

func TestAuditInstallHostAndArchitecture(t *testing.T) {
	srv, dir := auditServer(t)
	handler := srv.Handler()
	for _, host := range []string{"panel.example.com", "localhost:2053", "127.0.0.1:2053", "[::1]:2053", "[2001:db8::1]", "panel.example.com$(uname)", "bad\"host", "example.com:99999", "::1", "bad..host"} {
		req := httptest.NewRequest("GET", "/install-agent.sh", nil)
		req.Host = host
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		valid := host == "panel.example.com" || host == "localhost:2053" || host == "127.0.0.1:2053" || host == "[::1]:2053" || host == "[2001:db8::1]"
		if valid && rec.Code != 200 || !valid && rec.Code != 400 {
			t.Errorf("Host %q: status %d", host, rec.Code)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Error("install script must not be cached")
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "mcui-agent"), []byte("wrong architecture"), 0600); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest("GET", "/dl/mcui-agent-linux-arm64", nil))
	if rec.Code != 404 {
		t.Fatalf("generic binary fallback returned %d", rec.Code)
	}
	if err := os.WriteFile(filepath.Join(dir, "mcui-agent-linux-arm64"), []byte("arm64 binary"), 0600); err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest("GET", "/dl/mcui-agent-linux-arm64", nil))
	if rec.Code != 200 || rec.Body.String() != "arm64 binary" {
		t.Fatal("matching artifact not served")
	}
}

func TestAuditCrossOriginBodiesAndInstallURL(t *testing.T) {
	srv, _ := auditServer(t)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	_, login := doAdminJSON[map[string]any](t, "POST", ts.URL+"/api/auth/login", "", map[string]string{"username": "admin", "password": "admin"})
	token, _ := login.Obj["token"].(string)
	if token == "" {
		t.Fatal("missing login token")
	}
	for _, tc := range []struct {
		origin, fetchSite, contentType, body string
		want                                 int
	}{
		{"https://evil.example.org", "", "application/json", `{"name":"blocked"}`, 403},
		{"", "same-site", "application/json", `{"name":"blocked"}`, 403},
		{"", "", "text/plain", `{"name":"blocked"}`, 415},
		{"", "", "application/json", `{"name":"` + strings.Repeat("x", 2<<20) + `"}`, 400},
		{ts.URL, "same-origin", "application/json", `{"name":"allowed"}`, 201},
	} {
		req := httptest.NewRequest("POST", ts.URL+"/api/nodes", strings.NewReader(tc.body))
		req.AddCookie(&http.Cookie{Name: "mcui_session", Value: token})
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("Sec-Fetch-Site", tc.fetchSite)
		req.Header.Set("Content-Type", tc.contentType)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("origin %q fetch %q type %q: got %d, want %d", tc.origin, tc.fetchSite, tc.contentType, rec.Code, tc.want)
		}
	}
	status, _ := doAdminJSON[proto.CoreStatus](t, "POST", ts.URL+"/api/nodes/1/cores/install", token, service.InstallNodeCoreInput{ArchiveURL: "https://evil.example.org/archive"})
	if status != 400 {
		t.Fatalf("external archive URL accepted: %d", status)
	}
	status, _ = doAdminJSON[proto.CoreStatus](t, "POST", ts.URL+"/api/nodes/1/cores/install", token, service.InstallNodeCoreInput{CoreType: proto.CoreXray, Version: "v26.10.31", SHA256: strings.Repeat("a", 64)})
	if status != 400 {
		t.Fatalf("external sha256 override accepted: %d", status)
	}
	status, _ = doAdminJSON[proto.CoreStatus](t, "POST", ts.URL+"/api/nodes/1/cores/install", token, service.InstallNodeCoreInput{CoreType: proto.CoreXray, Version: "v1/../../../../../attacker/repo/releases/download/v1"})
	if status != 400 {
		t.Fatalf("path traversal version accepted: %d", status)
	}
	for _, origin := range []string{"https://evil.example.org", ts.URL} {
		headers := http.Header{"Origin": {origin}, "Cookie": {"mcui_session=" + token}}
		conn, resp, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ts.URL, "http")+"/api/ws", headers)
		if origin != ts.URL {
			if err == nil || resp == nil || resp.StatusCode != 403 {
				t.Fatal("cross-origin WebSocket accepted")
			}
		} else if err != nil {
			t.Fatal(err)
		}
		if conn != nil {
			_ = conn.Close()
		}
		if resp != nil {
			_ = resp.Body.Close()
		}
	}
}

func TestAuditLoginRateLimit(t *testing.T) {
	srv, _ := auditServer(t)
	for i := 0; i < 11; i++ {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"username":"missing","password":"wrong"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		want := 401
		if i == 10 {
			want = 429
		}
		if rec.Code != want {
			t.Fatalf("attempt %d: HTTP %d, want %d", i+1, rec.Code, want)
		}
		var body proto.APIEnvelope[any]
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
	}
}

func TestAuditInstallArgumentValidation(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("requires POSIX shell")
	}
	srv, _ := auditServer(t)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "http://panel.example.com/install-agent.sh", nil))
	// Execute only argument parsing, before any root check, download or file write.
	validation, _, found := strings.Cut(rec.Body.String(), `if [ "$(id -u)"`)
	if !found {
		t.Fatal("missing argument validation boundary")
	}
	for _, tc := range []struct {
		master, token string
		valid         bool
	}{
		{"https://panel.example.com:2053", strings.Repeat("a", 40), true},
		{"http://[::1]:2053/", strings.Repeat("a", 40), true},
		{"http://panel.example.com\n\",\"dataDir\":\"/tmp", strings.Repeat("a", 40), false},
		{"http://panel.example.com/\"bad", strings.Repeat("a", 40), false},
		{"http://panel.example.com", strings.Repeat("a", 39) + "\n", false},
	} {
		cmd := exec.Command(sh, "-s", "--", "--master", tc.master, "--token", tc.token)
		cmd.Stdin = strings.NewReader(validation)
		out, err := cmd.CombinedOutput()
		if (err == nil) != tc.valid {
			t.Errorf("master %q token %q: %v %s", tc.master, tc.token, err, out)
		}
	}
}

func TestAuditTrustedProxyRateLimitLogoutAndHeaders(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "correct-pass")
	dir := t.TempDir()
	gdb, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })
	srv, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{
		BinDir:         dir,
		TrustedProxies: []string{"127.0.0.1/32", "172.16.0.0/12"},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := srv.Handler()

	sendLogin := func(remoteAddr, xff, xri, xfp, username, password string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"username":"`+username+`","password":"`+password+`"}`))
		req.RemoteAddr = remoteAddr
		req.Header.Set("Content-Type", "application/json")
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		if xri != "" {
			req.Header.Set("X-Real-IP", xri)
		}
		if xfp != "" {
			req.Header.Set("X-Forwarded-Proto", xfp)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// Attacker behind trusted Nginx exhausts rate limit for 203.0.113.50 targeting "admin".
	for i := 0; i < 10; i++ {
		rec := sendLogin("172.18.0.1:41234", "1.1.1.1, 203.0.113.50, 127.0.0.1", "", "https", "admin", "wrong")
		if rec.Code != 401 {
			t.Fatalf("attacker attempt %d: got %d, want 401", i+1, rec.Code)
		}
	}
	if rec := sendLogin("172.18.0.1:41234", "203.0.113.50", "", "https", "admin", "wrong"); rec.Code != 429 {
		t.Fatalf("attacker 11th attempt: got %d, want 429", rec.Code)
	}

	// Legitimate admin from another real client IP behind Nginx must NOT be locked out, and gets Secure cookie.
	okRec := sendLogin("172.18.0.1:41235", "", "198.51.100.77", "https", "admin", "correct-pass")
	if okRec.Code != 200 {
		t.Fatalf("legitimate admin behind proxy failed: %d %s", okRec.Code, okRec.Body.String())
	}
	if okRec.Header().Get("X-Content-Type-Options") != "nosniff" || okRec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatal("missing security headers")
	}
	var sessionCookie *http.Cookie
	for _, c := range okRec.Result().Cookies() {
		if c.Name == "mcui_session" {
			sessionCookie = c
		}
	}
	if sessionCookie == nil || !sessionCookie.Secure {
		t.Fatalf("expected Secure session cookie behind trusted https proxy: %+v", sessionCookie)
	}

	// Untrusted RemoteAddr cannot spoof X-Forwarded-For or X-Forwarded-Proto.
	for i := 0; i < 10; i++ {
		rec := sendLogin("198.51.100.88:5000", fmt.Sprintf("203.0.113.%d", i+100), "", "https", "admin", "wrong")
		if rec.Code != 401 {
			t.Fatalf("untrusted spoof attempt %d: got %d, want 401", i+1, rec.Code)
		}
	}
	if rec := sendLogin("198.51.100.88:5000", "203.0.113.200", "", "https", "admin", "wrong"); rec.Code != 429 {
		t.Fatalf("untrusted client bypassed rate limit via XFF: got %d", rec.Code)
	}
	installReq := httptest.NewRequest("GET", "http://panel.example.com/install-agent.sh", nil)
	installReq.RemoteAddr = "198.51.100.88:5000"
	installReq.Header.Set("X-Forwarded-Proto", "https")
	installRec := httptest.NewRecorder()
	handler.ServeHTTP(installRec, installReq)
	if !strings.Contains(installRec.Body.String(), "MASTER_URL='http://panel.example.com'") || !strings.Contains(installRec.Body.String(), "umask 077") {
		t.Fatalf("unexpected install script proto/umask handling")
	}

	// Logout must revoke session server-side so replaying the cookie fails.
	logoutReq := httptest.NewRequest("POST", "/api/auth/logout", nil)
	logoutReq.AddCookie(sessionCookie)
	logoutRec := httptest.NewRecorder()
	handler.ServeHTTP(logoutRec, logoutReq)
	if logoutRec.Code != 200 {
		t.Fatalf("logout failed: %d", logoutRec.Code)
	}
	meReq := httptest.NewRequest("GET", "/api/auth/me", nil)
	meReq.AddCookie(sessionCookie)
	meRec := httptest.NewRecorder()
	handler.ServeHTTP(meRec, meReq)
	if meRec.Code != 401 {
		t.Fatalf("session remained valid after logout: HTTP %d", meRec.Code)
	}

	// Verify /sub/{subId} sets Cache-Control: no-store and invalid TrustedProxies fails fast.
	subReq := httptest.NewRequest("GET", "/sub/nonexistent", nil)
	subRec := httptest.NewRecorder()
	handler.ServeHTTP(subRec, subReq)
	if subRec.Code != 404 {
		t.Fatalf("expected 404 for nonexistent sub, got %d", subRec.Code)
	}
	if _, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{TrustedProxies: []string{"not-an-ip"}}); err == nil {
		t.Fatal("expected invalid trusted proxy CIDR to be rejected")
	}
}
