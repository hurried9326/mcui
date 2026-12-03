package server_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	agentcfg "github.com/hurried9326/mcui/internal/agent/config"
	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/internal/agent/core/singbox"
	agenttunnel "github.com/hurried9326/mcui/internal/agent/tunnel"
	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/sub"
	"github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestSingboxFullWorkflow(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("fake sing-box is a Linux shell executable")
	}
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin")
	root, err := os.MkdirTemp("", "mcui-sb-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })

	database, err := db.Open(filepath.Join(root, "master.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := database.DB(); _ = sqlDB.Close() })

	srv, err := server.New(database, tunnel.NewManager(), hub.New(), server.Config{BinDir: root})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	_, login := doAdminJSON[map[string]any](t, "POST", ts.URL+"/api/auth/login", "", map[string]string{"username": "admin", "password": "admin"})
	token, _ := login.Obj["token"].(string)
	if token == "" {
		t.Fatal("missing login token")
	}

	_, node := doAdminJSON[service.NodeWithEnroll](t, "POST", ts.URL+"/api/nodes", token, service.CreateNodeInput{Name: "sb-test", PublicHost: "example.com"})
	if !node.Success {
		t.Fatal(node.Msg)
	}

	agentDir := filepath.Join(root, "agent")
	mgr := core.NewManager(singbox.NewDriver(agentDir))
	cfg := &agentcfg.Config{MasterURL: ts.URL, EnrollToken: node.Obj.EnrollToken, DataDir: agentDir}
	client := agenttunnel.NewClient(filepath.Join(agentDir, "agent.json"), cfg, mgr)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer mgr.StopAll(context.Background())
	go func() { _ = client.RunLoop(ctx) }()

	wait := func(description string, fn func() bool) {
		t.Helper()
		end := time.Now().Add(20 * time.Second)
		for time.Now().Before(end) {
			if fn() {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %s", description)
	}

	wait("agent online", func() bool {
		_, r := doAdminJSON[model.Node](t, "GET", ts.URL+"/api/nodes/1", token, nil)
		return r.Obj.Online
	})

	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	script := []byte(`#!/bin/sh
case "$1" in
version)
  echo "sing-box version 1.14.6"
  echo "Tags: with_quic,with_utls,with_clash_api"
  ;;
check) exit 0 ;;
run) while :; do sleep 1; done ;;
esac
`)
	if err = tw.WriteHeader(&tar.Header{Name: "sing-box-1.14.6-linux-amd64/sing-box", Mode: 0755, Size: int64(len(script))}); err != nil {
		t.Fatal(err)
	}
	_, _ = tw.Write(script)
	_ = tw.Close()
	_ = gz.Close()

	sum := sha256.Sum256(buf.Bytes())
	archive := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(buf.Bytes()) }))
	defer archive.Close()

	srv.CoreService().SetArchiveURLForTest(archive.URL)
	srv.CoreService().SetSHA256ForTest(hex.EncodeToString(sum[:]))

	_, install := doAdminJSON[proto.CoreStatus](t, "POST", ts.URL+"/api/nodes/1/cores/install", token, service.InstallNodeCoreInput{CoreType: proto.CoreSingbox, Version: "v1.14.6"})
	if !install.Success {
		t.Fatal(install.Msg)
	}

	wait("sing-box installation", func() bool {
		_, r := doAdminJSON[model.Node](t, "GET", ts.URL+"/api/nodes/1", token, nil)
		for _, c := range r.Obj.Cores {
			if c.CoreType == proto.CoreSingbox && c.Installed {
				return true
			}
		}
		return false
	})

	_, ib := doAdminJSON[model.Inbound](t, "POST", ts.URL+"/api/inbounds", token, service.InboundInput{
		NodeID:         node.Obj.Node.ID,
		CoreType:       proto.CoreSingbox,
		Protocol:       proto.ProtocolAnyTLS,
		Port:           pickFreePort(t),
		Remark:         "anytls-main",
		StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"serverName":"example.com","selfSigned":true}}`),
	})
	if !ib.Success {
		t.Fatal(ib.Msg)
	}

	_, cl := doAdminJSON[model.Client](t, "POST", ts.URL+"/api/clients", token, service.ClientInput{
		Email:      "alice@example.com",
		SubID:      "sb-test",
		InboundIDs: []uint{ib.Obj.ID},
	})
	if !cl.Success {
		t.Fatal(cl.Msg)
	}

	wait("sing-box running", func() bool {
		_, r := doAdminJSON[model.Node](t, "GET", ts.URL+"/api/nodes/1", token, nil)
		for _, c := range r.Obj.Cores {
			if c.CoreType == proto.CoreSingbox && c.State == proto.CoreRunning {
				return true
			}
		}
		return false
	})

	for _, tc := range []struct {
		query       string
		userAgent   string
		contentType string
		want        string
		base64Body  bool
	}{
		{"?format=raw", "", "text/plain", "anytls://", false},
		{"?format=clash", "", "text/yaml", "type: anytls", false},
		{"?format=singbox", "", "application/json", `"type": "anytls"`, false},
		{"", "FlClash/0.9.3", "text/yaml", "mixed-port: 7890", false},
		{"", "mihomo/1.19.33", "text/yaml", "mixed-port: 7890", false},
		{"", "sing-box/1.12.0", "application/json", `"type": "anytls"`, false},
		{"", "Hiddify/2.0", "application/json", `"type": "anytls"`, false},
		{"?format=raw", "FlClash/0.9.3", "text/plain", "anytls://", false},
		{"?format=clash", "sing-box/1.12.0", "text/yaml", "type: anytls", false},
		{"", "Mozilla/5.0", "text/plain", "anytls://", true},
	} {
		req, err := http.NewRequest(http.MethodGet, ts.URL+"/sub/sb-test"+tc.query, nil)
		if err != nil {
			t.Fatal(err)
		}
		if tc.userAgent != "" {
			req.Header.Set("User-Agent", tc.userAgent)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		body := string(raw)
		if tc.base64Body {
			decoded, err := base64.StdEncoding.DecodeString(body)
			if err != nil {
				t.Fatalf("GET /sub/sb-test%s returned invalid default subscription encoding: %v", tc.query, err)
			}
			body = string(decoded)
		}
		if contentType := resp.Header.Get("Content-Type"); !strings.HasPrefix(contentType, tc.contentType) {
			t.Fatalf("GET /sub/sb-test%s with User-Agent %q returned Content-Type %q, want prefix %q", tc.query, tc.userAgent, contentType, tc.contentType)
		}
		if !strings.Contains(body, tc.want) {
			t.Fatalf("GET /sub/sb-test%s with User-Agent %q missing %q:\n%s", tc.query, tc.userAgent, tc.want, body)
		}
	}

	_, links := doAdminJSON[sub.SubscriptionBundle](t, "GET", ts.URL+"/api/clients/1/links", token, nil)
	if len(links.Obj.LinkItems) != 1 || links.Obj.LinkItems[0].CoreType != proto.CoreSingbox {
		t.Fatalf("links = %+v", links.Obj.LinkItems)
	}
}
