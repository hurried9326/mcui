package xray

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestDownloadRejectsOversizedArchive(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "268435457")
	}))
	defer srv.Close()
	d := NewDriver(t.TempDir())
	d.SetHTTPClientForTest(srv.Client())
	err := d.downloadArchive(context.Background(), srv.URL, filepath.Join(t.TempDir(), "archive"), strings.Repeat("0", 64))
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("oversized archive: %v", err)
	}
}

// The copied test executable is a small cross-platform stand-in for the Xray
// process. These tests exercise Driver's real subprocess and file lifecycle;
// they do not claim to verify Xray's wire protocol.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version":
			fmt.Println("Xray 26.10.31")
			os.Exit(0)
		case "run":
			releaseCheckRunCore()
			os.Exit(0)
		}
	}
	os.Exit(m.Run())
}

func releaseCheckRunCore() {
	args := os.Args[2:]
	for _, arg := range args {
		if arg == "-test" {
			if os.Getenv("MCUI_RELEASECHECK_FAIL_PREFLIGHT") == "1" {
				fmt.Fprintln(os.Stderr, "deliberately rejected candidate")
				os.Exit(9)
			}
			return
		}
	}
	configPath := ""
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "-config" {
			configPath = args[i+1]
		}
	}
	raw, err := os.ReadFile(configPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(10)
	}
	var cfg struct {
		Inbounds []struct {
			Tag      string `json:"tag"`
			Port     int    `json:"port"`
			Settings struct {
				Clients []struct {
					ID string `json:"id"`
				} `json:"clients"`
			} `json:"settings"`
		} `json:"inbounds"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(11)
	}
	if tag := os.Getenv("MCUI_RELEASECHECK_FAIL_START_TAG"); tag != "" {
		for _, ib := range cfg.Inbounds {
			if ib.Tag == tag {
				os.Exit(13)
			}
		}
	}
	for _, ib := range cfg.Inbounds {
		if ib.Tag == "mcui-api" {
			continue
		}
		allowed := map[string]bool{}
		for _, user := range ib.Settings.Clients {
			allowed[user.ID] = true
		}
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", ib.Port))
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(12)
		}
		go func(ln net.Listener, allowed map[string]bool) {
			for {
				conn, err := ln.Accept()
				if err != nil {
					return
				}
				go func(conn net.Conn) {
					defer conn.Close()
					_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
					line, _ := bufio.NewReader(conn).ReadString('\n')
					if allowed[strings.TrimSpace(line)] {
						_, _ = io.WriteString(conn, "allowed\n")
					} else {
						_, _ = io.WriteString(conn, "denied\n")
					}
				}(conn)
			}
		}(ln, allowed)
	}
	for {
		time.Sleep(time.Second)
	}
}

func releaseCheckDriver(t *testing.T) *Driver {
	t.Helper()
	d := NewDriver(t.TempDir())
	if err := os.MkdirAll(d.baseDir, 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.binaryPath(), raw, 0755); err != nil {
		t.Fatal(err)
	}
	d.refreshInstalledVersion()
	if d.state == proto.CoreUninstalled {
		t.Fatal("fake executable was not installed")
	}
	t.Cleanup(func() { _ = d.Stop(context.Background()) })
	return d
}

func releaseCheckSpec(t *testing.T, credential string) proto.DesiredCoreSpec {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return proto.DesiredCoreSpec{CoreType: proto.CoreXray, Inbounds: []proto.InboundSpec{{
		Tag: "releasecheck", Protocol: proto.ProtocolVLESS,
		Listen: "127.0.0.1", Port: port,
		Settings: json.RawMessage(`{"decryption":"none"}`),
		Users:    []proto.InboundUserSpec{{Email: "releasecheck", UUID: credential}},
	}}}
}

func releaseCheckCredential(spec proto.DesiredCoreSpec, credential string) bool {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", spec.Inbounds[0].Port), time.Second)
	if err != nil {
		return false
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(time.Second))
	_, _ = io.WriteString(conn, credential+"\n")
	line, _ := bufio.NewReader(conn).ReadString('\n')
	return line == "allowed\n"
}

func TestReleaseSecurityPreflightFailureDoesNotKeepRevokedCredential(t *testing.T) {
	t.Setenv("MCUI_RELEASECHECK_FAIL_PREFLIGHT", "")
	d := releaseCheckDriver(t)
	oldCredential := "11111111-1111-1111-1111-111111111111"
	spec := releaseCheckSpec(t, oldCredential)
	if _, err := d.ApplyState(context.Background(), spec); err != nil {
		t.Fatal(err)
	}
	if !releaseCheckCredential(spec, oldCredential) {
		t.Fatal("initial subprocess did not accept its configured credential")
	}
	desired := spec
	desired.Inbounds = append([]proto.InboundSpec(nil), spec.Inbounds...)
	desired.Inbounds[0].Users = []proto.InboundUserSpec{{Email: "replacement", UUID: "22222222-2222-2222-2222-222222222222"}}
	t.Setenv("MCUI_RELEASECHECK_FAIL_PREFLIGHT", "1")
	if _, err := d.ApplyState(context.Background(), desired); err == nil {
		t.Fatal("deliberate preflight failure was accepted")
	}
	restarted := NewDriver(filepath.Dir(filepath.Dir(d.baseDir)))
	t.Cleanup(func() { _ = restarted.Stop(context.Background()) })
	if err := restarted.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Start(context.Background()); err == nil {
		t.Fatal("revoked config started after restart")
	}
	if releaseCheckCredential(spec, oldCredential) {
		t.Fatal("revoked credential remains accepted by the old running subprocess after rejected replacement configuration")
	}
}

func TestReleaseSecurityRenderFailureDoesNotKeepRevokedCredential(t *testing.T) {
	d := releaseCheckDriver(t)
	oldCredential := "11111111-1111-1111-1111-111111111111"
	spec := releaseCheckSpec(t, oldCredential)
	if _, err := d.ApplyState(context.Background(), spec); err != nil {
		t.Fatal(err)
	}
	if !releaseCheckCredential(spec, oldCredential) {
		t.Fatal("initial subprocess did not accept its configured credential")
	}
	desired := spec
	desired.Inbounds = append([]proto.InboundSpec(nil), spec.Inbounds...)
	desired.Inbounds[0].Users = []proto.InboundUserSpec{{Email: "replacement", UUID: "22222222-2222-2222-2222-222222222222"}}
	desired.Inbounds[0].Settings = json.RawMessage(`[]`)
	if _, err := d.ApplyState(context.Background(), desired); err == nil {
		t.Fatal("malformed settings were accepted")
	}
	if releaseCheckCredential(spec, oldCredential) {
		t.Fatal("revoked credential remains accepted after render failure")
	}
	restarted := NewDriver(filepath.Dir(filepath.Dir(d.baseDir)))
	t.Cleanup(func() { _ = restarted.Stop(context.Background()) })
	if err := restarted.RestoreLKG(context.Background()); err != nil {
		t.Fatalf("blocked LKG should be skipped without failing startup: %v", err)
	}
	if restarted.Status().State == proto.CoreRunning {
		t.Fatal("revoked LKG was restored after render failure")
	}
}

func TestSafeCredentialRollbackForSpecRejectsMalformedSettings(t *testing.T) {
	oldSpec := proto.DesiredCoreSpec{CoreType: proto.CoreXray, Inbounds: []proto.InboundSpec{{
		Tag: "releasecheck", Protocol: proto.ProtocolVLESS, Listen: "127.0.0.1", Port: 12345,
		Settings: json.RawMessage(`{"decryption":"none"}`),
		Users:    []proto.InboundUserSpec{{Email: "releasecheck", UUID: "11111111-1111-1111-1111-111111111111"}},
	}}}
	oldConfig, _, err := RenderConfig(oldSpec, 10000)
	if err != nil {
		t.Fatal(err)
	}
	desired := oldSpec
	desired.Inbounds = append([]proto.InboundSpec(nil), oldSpec.Inbounds...)
	desired.Inbounds[0].Users = []proto.InboundUserSpec{{Email: "replacement", UUID: "22222222-2222-2222-2222-222222222222"}}
	desired.Inbounds[0].Settings = json.RawMessage(`[]`)
	if safeCredentialRollbackForSpec(oldConfig, desired) {
		t.Fatal("malformed settings should not authorize keeping the old credentials")
	}
}

func TestRestoreLKGKeepsAPIPortAndConfigHash(t *testing.T) {
	d := releaseCheckDriver(t)
	spec := releaseCheckSpec(t, "11111111-1111-1111-1111-111111111111")
	first, err := d.ApplyState(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	port := d.apiPort
	if err := d.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	restored := NewDriver(filepath.Dir(filepath.Dir(d.baseDir)))
	t.Cleanup(func() { _ = restored.Stop(context.Background()) })
	if err := restored.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if restored.apiPort != port {
		t.Fatalf("API port = %d, want %d", restored.apiPort, port)
	}
	result, err := restored.ApplyState(context.Background(), spec)
	if err != nil || !result.HotApplied || result.ConfigHash != first.ConfigHash {
		t.Fatalf("restored config restarted: %+v, %v", result, err)
	}
}

func TestRestoreLKGReplacesOccupiedAPIPort(t *testing.T) {
	d := releaseCheckDriver(t)
	spec := releaseCheckSpec(t, "11111111-1111-1111-1111-111111111111")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	occupied := listener.Addr().(*net.TCPAddr).Port
	raw, _, err := RenderConfig(spec, occupied)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.lkgConfigPath(), raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := d.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if d.apiPort == occupied || d.apiPort == 0 {
		t.Fatalf("invalid restored API port %d", d.apiPort)
	}
	result, err := d.ApplyState(context.Background(), spec)
	if err != nil || !result.HotApplied {
		t.Fatalf("updated LKG did not match: %+v %v", result, err)
	}
}
