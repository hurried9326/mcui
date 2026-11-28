package mita

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/hurried9326/mcui/pkg/proto"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestApplyStateWithRealMita(t *testing.T) {
	binary := os.Getenv("MCUI_TEST_MITA_BINARY")
	if binary == "" {
		t.Skip("set MCUI_TEST_MITA_BINARY to test a real mita binary")
	}
	dir, err := os.MkdirTemp("", "mcui-mita-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	target := filepath.Join(dir, "cores", "mita")
	if err = os.MkdirAll(target, 0700); err != nil {
		t.Fatal(err)
	}
	src, err := os.Open(binary)
	if err != nil {
		t.Fatal(err)
	}
	dst, err := os.OpenFile(filepath.Join(target, "mita"), os.O_CREATE|os.O_WRONLY, 0700)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.Copy(dst, src); err != nil {
		t.Fatal(err)
	}
	_ = src.Close()
	_ = dst.Close()
	d := NewDriver(dir)
	t.Cleanup(func() { _ = d.Stop(context.Background()) })
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	spec := proto.DesiredCoreSpec{CoreType: proto.CoreMita, Inbounds: []proto.InboundSpec{{Port: port, Protocol: proto.ProtocolMieru, Users: []proto.InboundUserSpec{{Email: "mcui-test", Password: "test-password"}}}}}
	if _, err = d.ApplyState(context.Background(), spec); err != nil {
		t.Fatalf("apply: %v, logs=%v", err, d.RecentLogs(30))
	}
	if d.Status().State != proto.CoreRunning {
		t.Fatalf("not running: %+v", d.Status())
	}
	if _, _, err = d.CollectTraffic(context.Background()); err != nil {
		t.Fatalf("metrics: %v", err)
	}
	if client := os.Getenv("MCUI_TEST_MIERU_BINARY"); client != "" {
		testRealTraffic(t, d, dir, client, port)
	}
	spec.Inbounds[0].Users = nil
	if _, err = d.ApplyState(context.Background(), spec); err != nil {
		t.Fatal(err)
	}
	if d.Status().State != proto.CoreStopped {
		t.Fatal("empty user list must stop mita")
	}
	if err = d.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if d.Status().State != proto.CoreStopped {
		t.Fatal("revoked users restored")
	}
}

// The optional client test uses a public HTTPS endpoint through the temporary proxy.
func testRealTraffic(t *testing.T, d *Driver, dir, binary string, serverPort int) {
	t.Helper()
	listeners := make([]net.Listener, 0, 2)
	for i := 0; i < 2; i++ {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		listeners = append(listeners, ln)
	}
	rpcPort := listeners[0].Addr().(*net.TCPAddr).Port
	socksPort := listeners[1].Addr().(*net.TCPAddr).Port
	for _, ln := range listeners {
		_ = ln.Close()
	}
	config := map[string]any{"profiles": []any{map[string]any{"profileName": "default", "user": map[string]any{"name": "mcui-test", "password": "test-password"}, "servers": []any{map[string]any{"ipAddress": "127.0.0.1", "portBindings": []any{map[string]any{"port": serverPort, "protocol": "TCP"}}}}}}, "activeProfile": "default", "rpcPort": rpcPort, "socks5Port": socksPort}
	raw, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "client.json")
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(binary, "run")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "HOME="+dir, "MIERU_CONFIG_JSON_FILE="+path)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	var lastErr error
	for i := 0; i < 10; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		curl := exec.CommandContext(ctx, "curl", "--noproxy", "", "--socks5-hostname", fmt.Sprintf("127.0.0.1:%d", socksPort), "--max-time", "5", "-fsSLo", os.DevNull, "https://example.com")
		lastErr = curl.Run()
		cancel()
		if lastErr == nil {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	if lastErr != nil {
		t.Fatalf("real Mieru proxy request failed: %v", lastErr)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		users, _, err := d.CollectTraffic(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if c := users["mcui-test"]; c.Up > 0 && c.Down > 0 {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal("real user traffic was not reported")
}
