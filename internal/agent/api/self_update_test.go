package api_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/hurried9326/mcui/internal/agent/api"
	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPerformSelfUpdate_ChecksumMismatch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("corrupted-binary"))
	}))
	defer srv.Close()

	dir := t.TempDir()
	execPath := filepath.Join(dir, "mcui-agent")
	if err := os.WriteFile(execPath, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}

	s := api.NewServer(core.NewManager(), nil, api.SelfUpdateConfig{
		MasterClient: srv.Client(),
		ExecPath:     execPath,
		BinaryURL:    srv.URL,
	})

	err := s.PerformSelfUpdate(context.Background(), proto.AgentUpdateRequest{
		Version: "v1.2.0",
		Size:    int64(len("corrupted-binary")),
		SHA256:  "0000000000000000000000000000000000000000000000000000000000000000",
	})
	if err == nil {
		t.Fatal("expected sha256 mismatch error")
	}

	got, _ := os.ReadFile(execPath)
	if string(got) != "old-binary" {
		t.Fatalf("original binary was modified on failure: %q", string(got))
	}
}

func TestPerformSelfUpdate_SmokeCheckAndAtomicReplace(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script smoke-check requires POSIX /bin/sh")
	}

	newScript := []byte("#!/bin/sh\nif [ \"$1\" = \"-version\" ]; then echo v1.2.0; exit 0; fi\nexit 1\n")
	sum := sha256.Sum256(newScript)
	hexSum := hex.EncodeToString(sum[:])

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(newScript)
	}))
	defer srv.Close()

	dir := t.TempDir()
	execPath := filepath.Join(dir, "mcui-agent")
	if err := os.WriteFile(execPath, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}

	s := api.NewServer(core.NewManager(), nil, api.SelfUpdateConfig{
		MasterClient: srv.Client(),
		ExecPath:     execPath,
		BinaryURL:    srv.URL,
	})

	err := s.PerformSelfUpdate(context.Background(), proto.AgentUpdateRequest{
		Version: "v1.2.0",
		Size:    int64(len(newScript)),
		SHA256:  hexSum,
	})
	if err != nil {
		t.Fatalf("PerformSelfUpdate: %v", err)
	}

	got, err := os.ReadFile(execPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(newScript) {
		t.Fatalf("expected replaced binary, got %q", string(got))
	}
}
