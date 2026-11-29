package server_test

import (
	"encoding/json"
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
