package server_test

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/tunnel"
)

func TestPhase1BackupSessionOnlyAndRestoreSecretReload(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin")
	dir := t.TempDir()
	gdb, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })
	srv, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{BinDir: dir, DataDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	handler := srv.Handler()

	// Interactive login session
	_, login := doAdminJSON[map[string]any](t, "POST", "http://panel.example.com/api/auth/login", "", nil)
	_ = login
	loginReq := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"username":"admin","password":"admin"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login failed: %d", loginRec.Code)
	}
	var loginEnv struct {
		Obj struct {
			Token string `json:"token"`
		} `json:"obj"`
	}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginEnv)
	sessionTok := loginEnv.Obj.Token
	if sessionTok == "" {
		t.Fatal("missing session token")
	}

	// Create an admin-scoped API token
	tokReq := httptest.NewRequest("POST", "/api/tokens", strings.NewReader(`{"name":"ops-admin","scope":"admin"}`))
	tokReq.Header.Set("Content-Type", "application/json")
	tokReq.Header.Set("Authorization", "Bearer "+sessionTok)
	tokRec := httptest.NewRecorder()
	handler.ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusCreated {
		t.Fatalf("create token failed: %d %s", tokRec.Code, tokRec.Body.String())
	}
	var tokEnv struct {
		Obj struct {
			Plaintext string `json:"plaintext"`
		} `json:"obj"`
	}
	_ = json.Unmarshal(tokRec.Body.Bytes(), &tokEnv)
	apiTok := tokEnv.Obj.Plaintext
	if !service.IsAPITokenFormat(apiTok) {
		t.Fatalf("unexpected api token format: %q", apiTok)
	}

	// H1: admin API token must be rejected on backup export/restore and backup settings update
	for _, tc := range []struct {
		method, path, ct, body string
	}{
		{"POST", "/api/backup/export", "application/json", "{}"},
		{"POST", "/api/backup/restore", "multipart/form-data; boundary=x", "--x--\r\n"},
		{"PUT", "/api/backup/settings", "application/json", `{"target":"s3"}`},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer "+apiTok)
		req.Header.Set("Content-Type", tc.ct)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s with admin API token returned %d, want 403 (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// Interactive session can export backup
	expReq := httptest.NewRequest("POST", "/api/backup/export", strings.NewReader(`{}`))
	expReq.Header.Set("Authorization", "Bearer "+sessionTok)
	expReq.Header.Set("Content-Type", "application/json")
	expRec := httptest.NewRecorder()
	handler.ServeHTTP(expRec, expReq)
	if expRec.Code != http.StatusOK || expRec.Body.Len() == 0 {
		t.Fatalf("session export failed: %d", expRec.Code)
	}
	backupArchive := expRec.Body.Bytes()

	// Change session_hmac_secret in DB after export so pre-restore secret differs from backup
	if err := gdb.Model(&model.Setting{}).Where("key = ?", "session_hmac_secret").Update("value", strings.Repeat("ff", 32)).Error; err != nil {
		t.Fatal(err)
	}

	// Restore using interactive session
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, err := mw.CreateFormFile("file", "backup.tar.gz")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write(backupArchive)
	_ = mw.Close()

	restReq := httptest.NewRequest("POST", "/api/backup/restore", &mpBuf)
	restReq.Header.Set("Authorization", "Bearer "+sessionTok)
	restReq.Header.Set("Content-Type", mw.FormDataContentType())
	restRec := httptest.NewRecorder()
	handler.ServeHTTP(restRec, restReq)
	if restRec.Code != http.StatusOK {
		t.Fatalf("session restore failed: %d %s", restRec.Code, restRec.Body.String())
	}

	// Old session token must now be rejected (epoch bumped & secret reloaded)
	meReq := httptest.NewRequest("GET", "/api/auth/me", nil)
	meReq.Header.Set("Authorization", "Bearer "+sessionTok)
	meRec := httptest.NewRecorder()
	handler.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusUnauthorized {
		t.Fatalf("old session token should be rejected after restore, got %d", meRec.Code)
	}

	// New login after restore must work with the reloaded secret
	reLoginReq := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"username":"admin","password":"admin"}`))
	reLoginReq.Header.Set("Content-Type", "application/json")
	reLoginRec := httptest.NewRecorder()
	handler.ServeHTTP(reLoginRec, reLoginReq)
	if reLoginRec.Code != http.StatusOK {
		t.Fatalf("re-login after restore failed: %d %s", reLoginRec.Code, reLoginRec.Body.String())
	}
}

func TestPhase1PanelBasePathCSPAndSanitization(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin")
	dir := t.TempDir()
	gdb, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })

	// Reject unsafe base path at startup
	if _, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{BasePath: `/bad"onload="alert(1)`}); err == nil {
		t.Fatal("expected unsafe BasePath to be rejected")
	}

	// Seed a tainted panelBasePath in DB to ensure GetSecuritySettings strips it
	_ = gdb.Create(&model.Setting{
		Key:   "security_settings",
		Value: `{"panelBasePath":"/evil\"><script>alert(1)</script>","subPath":"/sub"}`,
	}).Error

	srv, err := server.New(gdb, tunnel.NewManager(), hub.New(), server.Config{BinDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	if rec.Code == http.StatusOK {
		if strings.Contains(rec.Body.String(), "<script>alert(1)</script>") {
			t.Fatal("tainted panelBasePath leaked into HTML")
		}
		csp := rec.Header().Get("Content-Security-Policy")
		if !strings.Contains(csp, "default-src 'self'") || !strings.Contains(csp, "nonce-") {
			t.Fatalf("expected strict CSP header with nonce on SPA response, got %q", csp)
		}
	}
}
