package tunnel

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
	"github.com/hurried9326/mcui/internal/agent/config"
)

func TestTunnelHandshakeDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   string
	}{
		{"missing header", 401, `{"success":false,"msg":"missing bearer token"}`, "forwards the Authorization header"},
		{"stale or disabled", 401, `{"success":false,"msg":"invalid or disabled node token","obj":"secret"}`, "re-enroll"},
		{"proxy page", 401, `<html>secret</html>`, "upstream authentication"},
		{"unrecognized message", 401, `{"success":false,"msg":"missing bearer token: secret"}`, "upstream authentication"},
		{"empty", 401, "", "upstream authentication"},
		{"truncated", 401, `{"success":false,"msg":"missing bearer token","obj":"` + strings.Repeat("x", 2048) + `"}`, "upstream authentication"},
		{"other status", 502, `{"success":false,"msg":"missing bearer token"}`, "HTTP 502"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/agent/tunnel" || r.Header.Get("Authorization") != "Bearer node-secret" {
					t.Error("expected a tunnel request using the saved node token")
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			cfg := &config.Config{MasterURL: srv.URL, NodeToken: "node-secret", EnrollToken: "enroll-secret"}
			before := *cfg
			c := &Client{cfg: cfg}
			if err := c.EnrollIfNeeded(t.Context()); err != nil {
				t.Fatal(err)
			}
			err := c.connectOnce(t.Context())
			if !errors.Is(err, websocket.ErrBadHandshake) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected handshake failure with %q, got %v", tc.want, err)
			}
			if strings.Contains(err.Error(), "secret") || *cfg != before {
				t.Fatal("handshake failure exposed or changed credentials")
			}
			if tc.status == 401 && !strings.Contains(err.Error(), "HTTP 401") {
				t.Error("missing HTTP 401 status")
			}
			if tc.status != 401 && strings.Contains(err.Error(), "Authorization") {
				t.Error("unexpected authentication hint for a non-401 response")
			}
		})
	}
}

func TestRunLoopWarnsOnlyForConflictingTokens(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	defer slog.SetDefault(old)
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	ctx, cancel := context.WithCancel(t.Context())
	cancel() // Check startup diagnostics without dialing or waiting for a retry.
	for _, cfg := range []*config.Config{
		{NodeToken: "node-secret"},
		{EnrollToken: "enroll-secret"},
		{NodeToken: "node-secret", EnrollToken: "enroll-secret"},
	} {
		logs.Reset()
		c := &Client{cfg: cfg}
		if err := c.RunLoop(ctx); err != nil {
			t.Fatalf("unexpected shutdown error: %v", err)
		}
		want := cfg.NodeToken != "" && cfg.EnrollToken != ""
		if strings.Contains(logs.String(), "using nodeToken and skipping enrollment") != want || strings.Contains(logs.String(), "secret") {
			t.Error("unexpected or unsafe token priority diagnostic")
		}
	}
}
