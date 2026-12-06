package xray

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase1DownloadHTTPSAndTagAndCertPathGuards(t *testing.T) {
	// H5: Agent xray driver requires HTTPS for archive downloads
	d := NewDriver(t.TempDir())
	if err := d.Install(context.Background(), proto.InstallCoreRequest{
		CoreType:   proto.CoreXray,
		Version:    "v26.10.31",
		ArchiveURL: "http://github.com/XTLS/Xray-core/releases/download/v26.10.31/Xray-linux-64.zip",
		SHA256:     strings.Repeat("a", 64),
	}); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("expected non-HTTPS download URL to be rejected, got: %v", err)
	}

	// H6: Reserved tag "mcui-api" and duplicate inbound tags must be rejected
	if _, _, err := RenderConfigWithCertificateDir(proto.DesiredCoreSpec{
		Inbounds: []proto.InboundSpec{{
			Tag:      "mcui-api",
			Protocol: proto.ProtocolVLESS,
			Port:     10001,
		}},
	}, 19090, ""); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Fatalf("expected mcui-api inbound tag to be rejected, got: %v", err)
	}

	if _, _, err := RenderConfigWithCertificateDir(proto.DesiredCoreSpec{
		Inbounds: []proto.InboundSpec{
			{Tag: "dup-ib", Protocol: proto.ProtocolVLESS, Port: 10001},
			{Tag: "dup-ib", Protocol: proto.ProtocolVLESS, Port: 10002},
		},
	}, 19090, ""); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("expected duplicate inbound tag to be rejected, got: %v", err)
	}

	// H8: Manual certificate paths outside allowed directories must be rejected
	if _, _, err := RenderConfigWithCertificateDir(proto.DesiredCoreSpec{
		Inbounds: []proto.InboundSpec{{
			Tag:            "vless-tls",
			Protocol:       proto.ProtocolVLESS,
			Port:           10443,
			StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls","tlsSettings":{"certificates":[{"certificateFile":"/etc/passwd","keyFile":"/root/.ssh/id_rsa"}]}}`),
		}},
	}, 19090, t.TempDir()); err == nil || !strings.Contains(err.Error(), "outside allowed") {
		t.Fatalf("expected arbitrary certificate path to be rejected, got: %v", err)
	}
}

func TestPhase1ExtractZipHardening(t *testing.T) {
	binName := "xray"
	if runtime.GOOS == "windows" {
		binName = "xray.exe"
	}

	// 1. Symlink targeting allowlisted name must be rejected
	var symlinkZip bytes.Buffer
	zw := zip.NewWriter(&symlinkZip)
	hdr := &zip.FileHeader{Name: "nested/" + binName, Method: zip.Deflate}
	hdr.SetMode(fs.ModeSymlink | 0o777)
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = w.Write([]byte("/etc/passwd"))
	_ = zw.Close()

	zipPath := filepath.Join(t.TempDir(), "symlink.zip")
	if err := os.WriteFile(zipPath, symlinkZip.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := extractZip(zipPath, t.TempDir()); err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Fatalf("expected symlink entry to be rejected, got: %v", err)
	}

	// 2. Non-allowlisted files (e.g. evil.sh) are skipped while valid allowlisted files are extracted
	var normalZip bytes.Buffer
	zw2 := zip.NewWriter(&normalZip)
	for name, content := range map[string]string{
		binName:   "xray-bin",
		"evil.sh": "#!/bin/sh\nrm -rf /\n",
	} {
		fw, err := zw2.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = fw.Write([]byte(content))
	}
	_ = zw2.Close()

	zipPath2 := filepath.Join(t.TempDir(), "mixed.zip")
	if err := os.WriteFile(zipPath2, normalZip.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	if err := extractZip(zipPath2, dest); err != nil {
		t.Fatalf("extractZip failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dest, "evil.sh")); !os.IsNotExist(err) {
		t.Fatal("non-allowlisted evil.sh should not be extracted")
	}
	if _, err := os.Stat(filepath.Join(dest, binName)); err != nil {
		t.Fatalf("expected %s to be extracted: %v", binName, err)
	}
}
