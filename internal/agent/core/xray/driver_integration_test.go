package xray

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/hurried9326/mcui/pkg/crypto"
	"github.com/hurried9326/mcui/pkg/proto"
)

// TestApplyStateWithRealXray exercises the candidate file using Xray's real
// format detection and starts a temporary instance with a VLESS/Reality inbound.
func TestApplyStateWithRealXray(t *testing.T) {
	bin := os.Getenv("MCUI_TEST_XRAY_BINARY")
	if bin == "" {
		t.Skip("set MCUI_TEST_XRAY_BINARY to test with a real Xray binary")
	}

	dataDir := t.TempDir()
	baseDir := filepath.Join(dataDir, "cores", "xray")
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		t.Fatal(err)
	}
	copyFile := func(src, dst string, mode os.FileMode) {
		t.Helper()
		in, err := os.Open(src)
		if err != nil {
			t.Fatal(err)
		}
		defer in.Close()
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(out, in); err != nil {
			out.Close()
			t.Fatal(err)
		}
		if err := out.Close(); err != nil {
			t.Fatal(err)
		}
	}
	driver := NewDriver(dataDir)
	copyFile(bin, driver.binaryPath(), 0o755)
	copyFile(filepath.Join(filepath.Dir(bin), "geoip.dat"), filepath.Join(baseDir, "geoip.dat"), 0o644)
	driver.refreshInstalledVersion()
	t.Cleanup(func() { _ = driver.Stop(context.Background()) })

	keys, err := crypto.GenerateRealityKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	stream, err := json.Marshal(map[string]any{
		"network": "tcp", "security": "reality",
		"realitySettings": map[string]any{
			"dest": "www.microsoft.com:443", "serverNames": []string{"www.microsoft.com"},
			"privateKey": keys.PrivateKey, "shortIds": []string{"0123456789abcdef"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	port, err := pickFreeLocalPort()
	if err != nil {
		t.Fatal(err)
	}
	result, err := driver.ApplyState(context.Background(), proto.DesiredCoreSpec{
		CoreType: proto.CoreXray,
		Inbounds: []proto.InboundSpec{{
			Tag: "test-inbound", Protocol: proto.ProtocolVLESS, Listen: "127.0.0.1", Port: port,
			StreamSettings: stream,
			Users:          []proto.InboundUserSpec{{Email: "test@example.com", UUID: "01234567-89ab-cdef-0123-456789abcdef", Flow: "xtls-rprx-vision"}},
		}},
	})
	if err != nil {
		t.Fatalf("apply configuration with real Xray: %v", err)
	}
	if !result.Applied || driver.Status().State != proto.CoreRunning {
		t.Fatalf("configuration not running: result=%+v status=%+v", result, driver.Status())
	}
	if _, err := os.Stat(driver.configPath()); err != nil {
		t.Fatalf("applied config: %v", err)
	}
	if _, err := os.Stat(filepath.Join(baseDir, "config.candidate.json")); !os.IsNotExist(err) {
		t.Fatalf("candidate config was not removed: %v", err)
	}
}
