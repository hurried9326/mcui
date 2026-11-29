package mita

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestInstallRequiresSHA256BeforeDownload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("invalid digest reached download") }))
	defer srv.Close()
	for _, checksum := range []string{"", "abc", strings.Repeat("g", 64)} {
		if err := NewDriver(t.TempDir()).Install(context.Background(), proto.InstallCoreRequest{ArchiveURL: srv.URL, SHA256: checksum}); err == nil {
			t.Fatalf("accepted digest %q", checksum)
		}
	}
}

func TestInvalidCandidateParseRevokesStaleLKG(t *testing.T) {
	d := NewDriver(t.TempDir())
	if err := os.MkdirAll(d.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(d.bin(), []byte("#!/bin/sh\necho 3.39.0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	d.state = proto.CoreStopped
	d.version = "v3.39.0"
	if err := os.WriteFile(d.lkg(), []byte(`{"users":[{"name":"revoked-user","password":"old-password"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	// Candidate removes revoked-user, but fails mieru.Parse due to invalid port range.
	_, err := d.ApplyState(context.Background(), proto.DesiredCoreSpec{
		CoreType: proto.CoreMita,
		Inbounds: []proto.InboundSpec{{
			Protocol: proto.ProtocolMieru,
			Port:     10000,
			Settings: []byte(`{"portRange":"99999-100000"}`),
			Users:    []proto.InboundUserSpec{{Email: "new-user", Password: "new-password"}},
		}},
	})
	if err == nil {
		t.Fatal("expected invalid mieru settings to fail")
	}
	if _, statErr := os.Stat(d.lkg()); !os.IsNotExist(statErr) {
		t.Fatalf("stale mita LKG with revoked user was not removed: %v", statErr)
	}
}
