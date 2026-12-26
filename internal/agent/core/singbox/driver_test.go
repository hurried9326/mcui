package singbox

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	err := d.downloadArchive(context.Background(), srv.URL, filepath.Join(t.TempDir(), "archive"), stringsRepeat("0", 64))
	if err == nil || !contains(err.Error(), "too large") {
		t.Fatalf("oversized archive error = %v", err)
	}
}

func stringsRepeat(s string, n int) string {
	var b bytes.Buffer
	for i := 0; i < n; i++ {
		b.WriteString(s)
	}
	return b.String()
}

func contains(s, sub string) bool {
	return bytes.Contains([]byte(s), []byte(sub))
}

func TestMain(m *testing.M) {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version":
			if os.Getenv("MCUI_SINGBOX_FAIL_VERSION") == "1" {
				fmt.Fprintln(os.Stderr, "missing runtime library")
				os.Exit(9)
			}
			fmt.Println("sing-box version 1.14.6")
			fmt.Println("Tags: with_quic,with_utls,with_clash_api,with_v2ray_api")
			os.Exit(0)
		case "check":
			if os.Getenv("MCUI_SINGBOX_FAIL_PREFLIGHT") == "1" {
				fmt.Fprintln(os.Stderr, "deliberately rejected sing-box candidate")
				os.Exit(9)
			}
			os.Exit(0)
		case "run":
			runFakeSingbox()
			os.Exit(0)
		}
	}
	os.Exit(m.Run())
}

func runFakeSingbox() {
	args := os.Args[2:]
	configPath := ""
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "-c" {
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
			Tag        string `json:"tag"`
			ListenPort int    `json:"listen_port"`
			Users      []struct {
				UUID     string `json:"uuid"`
				Password string `json:"password"`
			} `json:"users"`
		} `json:"inbounds"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(11)
	}
	if tag := os.Getenv("MCUI_SINGBOX_FAIL_START_TAG"); tag != "" {
		for _, ib := range cfg.Inbounds {
			if ib.Tag == tag {
				os.Exit(13)
			}
		}
	}
	for _, ib := range cfg.Inbounds {
		if ib.ListenPort <= 0 {
			continue
		}
		allowed := map[string]bool{}
		for _, u := range ib.Users {
			if u.UUID != "" {
				allowed[u.UUID] = true
			}
			if u.Password != "" {
				allowed[u.Password] = true
			}
		}
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", ib.ListenPort))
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
					if allowed[string(bytes.TrimSpace([]byte(line)))] {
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

func fakeDriver(t *testing.T) *Driver {
	t.Helper()
	d := NewDriver(t.TempDir())
	if err := os.MkdirAll(d.baseDir, 0o700); err != nil {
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
	if err := os.WriteFile(d.binaryPath(), raw, 0o755); err != nil {
		t.Fatal(err)
	}
	d.refreshInstalledVersion()
	if d.state == proto.CoreUninstalled || d.version != "v1.14.6" || !d.hasV2RayAPI {
		t.Fatalf("unexpected fake driver state: %+v", d.Status())
	}
	t.Cleanup(func() { _ = d.Stop(context.Background()) })
	return d
}

func fakeSpec(t *testing.T, credential string) proto.DesiredCoreSpec {
	t.Helper()
	port, err := pickFreeLocalPort()
	if err != nil {
		t.Fatal(err)
	}
	return proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{{
			Tag:            "anytls-test",
			Protocol:       proto.ProtocolAnyTLS,
			Listen:         "127.0.0.1",
			Port:           port,
			StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"selfSigned":true}}`),
			Users:          []proto.InboundUserSpec{{Email: "alice@example.com", Password: credential}},
		}},
	}
}

func checkCredential(spec proto.DesiredCoreSpec, credential string) bool {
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

func TestInstallExtractTarGz(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}

	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	binName := "sing-box"
	if filepath.Ext(exe) == ".exe" {
		binName = "sing-box.exe"
	}
	if err := tw.WriteHeader(&tar.Header{
		Name: "sing-box-1.14.6-linux-amd64/" + binName,
		Mode: 0o755,
		Size: int64(len(raw)),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(raw); err != nil {
		t.Fatal(err)
	}
	_ = tw.Close()
	_ = gz.Close()

	sum := sha256.Sum256(buf.Bytes())
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(buf.Bytes())
	}))
	defer srv.Close()

	d := NewDriver(t.TempDir())
	d.SetHTTPClientForTest(srv.Client())
	req := proto.InstallCoreRequest{
		CoreType:   proto.CoreSingbox,
		Version:    "v1.14.6",
		ArchiveURL: srv.URL,
		SHA256:     hex.EncodeToString(sum[:]),
	}
	t.Setenv("MCUI_SINGBOX_FAIL_VERSION", "1")
	err = d.Install(context.Background(), req)
	if err == nil || !contains(err.Error(), "sing-box version") || !contains(err.Error(), "missing runtime library") {
		t.Fatalf("missing version diagnostic: %v", err)
	}
	if st := d.Status(); st.Installed || st.ErrorMsg != err.Error() {
		t.Fatalf("unexpected status after failed probe: %+v", st)
	}
	t.Setenv("MCUI_SINGBOX_FAIL_VERSION", "")
	if err := d.Install(context.Background(), req); err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	st := d.Status()
	if !st.Installed || st.Version != "v1.14.6" || st.State != proto.CoreStopped {
		t.Fatalf("unexpected status after Install: %+v", st)
	}
}

func TestPreflightFailureDoesNotKeepRevokedCredential(t *testing.T) {
	t.Setenv("MCUI_SINGBOX_FAIL_PREFLIGHT", "")
	d := fakeDriver(t)
	oldCred := "old-secret-1111"
	spec := fakeSpec(t, oldCred)
	if _, err := d.ApplyState(context.Background(), spec); err != nil {
		t.Fatal(err)
	}
	if !checkCredential(spec, oldCred) {
		t.Fatal("initial subprocess did not accept old credential")
	}

	desired := spec
	desired.Inbounds = append([]proto.InboundSpec(nil), spec.Inbounds...)
	desired.Inbounds[0].Users = []proto.InboundUserSpec{{Email: "bob@example.com", Password: "new-secret-2222"}}
	t.Setenv("MCUI_SINGBOX_FAIL_PREFLIGHT", "1")
	if _, err := d.ApplyState(context.Background(), desired); err == nil {
		t.Fatal("expected preflight failure")
	}

	restarted := NewDriver(filepath.Dir(filepath.Dir(d.baseDir)))
	t.Cleanup(func() { _ = restarted.Stop(context.Background()) })
	if err := restarted.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Start(context.Background()); err == nil {
		t.Fatal("revoked config started after restart")
	}
	if checkCredential(spec, oldCred) {
		t.Fatal("revoked credential remained active after preflight failure")
	}
}

func TestRestoreLKGKeepsAPIPortAndReplacesOccupied(t *testing.T) {
	d := fakeDriver(t)
	spec := fakeSpec(t, "secret-1234")
	first, err := d.ApplyState(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	port := d.apiPort
	if port == 0 {
		t.Fatal("expected allocated API port")
	}
	if err := d.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}

	restored := NewDriver(filepath.Dir(filepath.Dir(d.baseDir)))
	t.Cleanup(func() { _ = restored.Stop(context.Background()) })
	if err := restored.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if restored.apiPort != port {
		t.Fatalf("restored API port = %d, want %d", restored.apiPort, port)
	}
	res, err := restored.ApplyState(context.Background(), spec)
	if err != nil || !res.HotApplied || res.ConfigHash != first.ConfigHash {
		t.Fatalf("unexpected hot apply after RestoreLKG: %+v, %v", res, err)
	}
	_ = restored.Stop(context.Background())

	// Now occupy the port and verify RestoreLKG reallocates it
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	restored2 := NewDriver(filepath.Dir(filepath.Dir(d.baseDir)))
	t.Cleanup(func() { _ = restored2.Stop(context.Background()) })
	if err := restored2.RestoreLKG(context.Background()); err != nil {
		t.Fatal(err)
	}
	if restored2.apiPort == port || restored2.apiPort == 0 {
		t.Fatalf("expected occupied API port %d to be reallocated, got %d", port, restored2.apiPort)
	}
}

func TestApplyStateWithRealSingbox(t *testing.T) {
	bin := os.Getenv("MCUI_TEST_SINGBOX_BINARY")
	if bin == "" {
		t.Skip("set MCUI_TEST_SINGBOX_BINARY to test with a real sing-box binary")
	}

	dataDir := t.TempDir()
	driver := NewDriver(dataDir)
	if err := os.MkdirAll(driver.baseDir, 0o700); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(bin)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(driver.binaryPath(), raw, 0o755); err != nil {
		t.Fatal(err)
	}
	driver.refreshInstalledVersion()
	t.Cleanup(func() { _ = driver.Stop(context.Background()) })

	hy2Port, _ := pickFreeLocalPort()
	tuicPort, _ := pickFreeLocalPort()
	anytlsPort, _ := pickFreeLocalPort()

	users := []proto.InboundUserSpec{{
		Email:    "real@example.com",
		UUID:     "01234567-89ab-cdef-0123-456789abcdef",
		Password: "test-password-123",
	}}

	res, err := driver.ApplyState(context.Background(), proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		Inbounds: []proto.InboundSpec{
			{
				Tag: "hy2-real", Protocol: proto.ProtocolHysteria2, Listen: "127.0.0.1", Port: hy2Port,
				Settings:       json.RawMessage(`{"obfsType":"salamander","obfsPassword":"obfs"}`),
				StreamSettings: json.RawMessage(`{"network":"udp","security":"tls","tlsSettings":{"selfSigned":true}}`),
				Users:          users,
			},
			{
				Tag: "tuic-real", Protocol: proto.ProtocolTUIC, Listen: "127.0.0.1", Port: tuicPort,
				Settings:       json.RawMessage(`{"congestionControl":"bbr"}`),
				StreamSettings: json.RawMessage(`{"network":"udp","security":"tls","tlsSettings":{"selfSigned":true}}`),
				Users:          users,
			},
			{
				Tag: "anytls-real", Protocol: proto.ProtocolAnyTLS, Listen: "127.0.0.1", Port: anytlsPort,
				StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"selfSigned":true}}`),
				Users:          users,
			},
		},
	})
	if err != nil {
		t.Fatalf("ApplyState with real sing-box failed: %v", err)
	}
	if !res.Applied || driver.Status().State != proto.CoreRunning {
		t.Fatalf("unexpected real sing-box status: res=%+v status=%+v logs=%v", res, driver.Status(), driver.RecentLogs(20))
	}
}
