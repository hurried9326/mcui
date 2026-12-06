package server_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	agentcfg "github.com/hurried9326/mcui/internal/agent/config"
	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/internal/agent/core/mita"
	agenttunnel "github.com/hurried9326/mcui/internal/agent/tunnel"
	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/server"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/sub"
	"github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/proto"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestMitaFullWorkflow(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("fake mita is a Linux shell executable")
	}
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin")
	root, err := os.MkdirTemp("", "mcui-e2e-")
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
	_, node := doAdminJSON[service.NodeWithEnroll](t, "POST", ts.URL+"/api/nodes", token, service.CreateNodeInput{Name: "mita-test", PublicHost: "example.com"})
	if !node.Success {
		t.Fatal(node.Msg)
	}
	agentDir := filepath.Join(root, "agent")
	mitaDrv := mita.NewDriver(agentDir)
	mgr := core.NewManager(mitaDrv)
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
version) echo 3.39.0 ;;
run) while :; do sleep 1; done ;;
status) echo 'mita server status is "RUNNING"' ;;
get) n=0; test ! -f metric || n=$(cat metric); n=$((n + 100)); echo "$n" > metric; printf '{"users":{"alice@example.com":{"UploadBytes":%s,"DownloadBytes":%s}}}\n' "$n" "$n" ;;
esac
`)
	if err = tw.WriteHeader(&tar.Header{Name: "mita", Mode: 0755, Size: int64(len(script))}); err != nil {
		t.Fatal(err)
	}
	_, _ = tw.Write(script)
	_ = tw.Close()
	_ = gz.Close()
	sum := sha256.Sum256(buf.Bytes())
	archive := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(buf.Bytes()) }))
	defer archive.Close()
	mitaDrv.SetHTTPClientForTest(archive.Client())
	srv.CoreService().SetArchiveURLForTest(archive.URL)
	srv.CoreService().SetSHA256ForTest(hex.EncodeToString(sum[:]))
	_, install := doAdminJSON[proto.CoreStatus](t, "POST", ts.URL+"/api/nodes/1/cores/install", token, service.InstallNodeCoreInput{CoreType: proto.CoreMita, Version: "v3.39.0"})
	if !install.Success {
		t.Fatal(install.Msg)
	}
	wait("mita installation", func() bool {
		_, r := doAdminJSON[model.Node](t, "GET", ts.URL+"/api/nodes/1", token, nil)
		for _, c := range r.Obj.Cores {
			if c.CoreType == proto.CoreMita && c.Installed {
				return true
			}
		}
		return false
	})
	_, ib := doAdminJSON[model.Inbound](t, "POST", ts.URL+"/api/inbounds", token, service.InboundInput{NodeID: node.Obj.Node.ID, CoreType: proto.CoreMita, Protocol: proto.ProtocolMieru, Port: pickFreePort(t), Remark: "mieru"})
	if !ib.Success {
		t.Fatal(ib.Msg)
	}
	_, cl := doAdminJSON[model.Client](t, "POST", ts.URL+"/api/clients", token, service.ClientInput{Email: "alice@example.com", SubID: "mita-test", InboundIDs: []uint{ib.Obj.ID}})
	if !cl.Success {
		t.Fatal(cl.Msg)
	}
	wait("traffic", func() bool {
		_, r := doAdminJSON[[]model.Client](t, "GET", ts.URL+"/api/clients", token, nil)
		return len(r.Obj) > 0 && r.Obj[0].Up > 0 && r.Obj[0].Down > 0
	})
	response, err := http.Get(ts.URL + "/sub/mita-test?format=raw")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if !strings.HasPrefix(string(raw), "mierus://") {
		t.Fatalf("subscription %q", raw)
	}
	_, links := doAdminJSON[sub.SubscriptionBundle](t, "GET", ts.URL+"/api/clients/1/links", token, nil)
	if len(links.Obj.LinkItems) != 1 || links.Obj.LinkItems[0].CoreType != proto.CoreMita {
		t.Fatalf("links %+v", links.Obj.LinkItems)
	}
}
