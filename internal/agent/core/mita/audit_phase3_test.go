package mita

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase3MitaEnvAndRevocationBlocksStaleRollback(t *testing.T) {
	d := NewDriver(t.TempDir())
	for _, entry := range d.env() {
		if strings.HasPrefix(entry, "MITA_INSECURE_UDS=") {
			t.Fatalf("mita env must not set MITA_INSECURE_UDS: %s", entry)
		}
	}

	// safeRollback must reject revoked users even when old password is empty.
	old := []byte(`{"users":[{"name":"revoked-empty","password":""}]}`)
	desired := []byte(`{"users":[{"name":"other","password":"pw"}]}`)
	if safeRollback(old, desired) {
		t.Fatal("safeRollback allowed rolling back a revoked user with empty password")
	}

	// Start must refuse when lkgBlock marker is present.
	if err := os.MkdirAll(d.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.bin(), []byte("#!/bin/sh\necho 3.39.0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.cfg(), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.lkgBlock(), []byte("revoked"), 0o600); err != nil {
		t.Fatal(err)
	}
	d.state = proto.CoreStopped
	if err := d.Start(context.Background()); err == nil || !strings.Contains(err.Error(), "revoked") {
		t.Fatalf("expected Start to refuse revoked config, got: %v", err)
	}
}
