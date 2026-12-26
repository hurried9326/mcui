package xray

import (
	"bytes"
	"context"
	"errors"
	"net"
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestXrayStartupFailureRestoresOnlySafeAddition(t *testing.T) {
	ctx := context.Background()
	d := releaseCheckDriver(t)
	const credential = "11111111-1111-1111-1111-111111111111"
	spec := releaseCheckSpec(t, credential)
	initial, err := d.ApplyState(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	extra := releaseCheckSpec(t, credential).Inbounds[0]
	extra.Tag = "fail-on-start"
	spec.Inbounds = append(spec.Inbounds, extra)
	t.Setenv("MCUI_RELEASECHECK_FAIL_START_TAG", extra.Tag)
	if res, err := d.ApplyState(ctx, spec); err == nil || res.Applied || !strings.Contains(err.Error(), "restored previous configuration") {
		t.Fatalf("expected failed apply with rollback: %+v %v", res, err)
	}
	if st := d.Status(); st.ConfigHash != initial.ConfigHash || st.State != proto.CoreRunning || !releaseCheckCredential(spec, credential) {
		t.Fatalf("old listener not restored: %+v", st)
	}
	if err := d.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	if err := d.RestoreLKG(ctx); err != nil || !releaseCheckCredential(spec, credential) {
		t.Fatalf("LKG unavailable after restart: %v", err)
	}
	spec.Inbounds[0].Users = nil
	if _, err := d.ApplyState(ctx, spec); err == nil {
		t.Fatal("unexpected success")
	}
	if err := d.RestoreLKG(ctx); err != nil || d.Status().State == proto.CoreRunning || releaseCheckCredential(spec, credential) {
		t.Fatalf("revoked listener restored: %v", err)
	}
}

func TestPortConflictKeepsRunningXrayAndRetries(t *testing.T) {
	ctx := context.Background()
	d := releaseCheckDriver(t)
	const credential = "11111111-1111-1111-1111-111111111111"
	spec := releaseCheckSpec(t, credential)
	initial, err := d.ApplyState(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	cmd := d.cmd
	old, err := os.ReadFile(d.lkgConfigPath())
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	extra := spec.Inbounds[0]
	extra.Tag, extra.Port = "new", ln.Addr().(*net.TCPAddr).Port
	spec.Inbounds = append(spec.Inbounds, extra)
	for range 2 {
		res, err := d.ApplyState(ctx, spec)
		if res.Applied || !errors.Is(err, syscall.EADDRINUSE) || !strings.Contains(err.Error(), ln.Addr().String()) {
			t.Fatalf("missing port conflict: %+v, %v", res, err)
		}
		if st := d.Status(); st.State != proto.CoreRunning || st.ConfigHash != initial.ConfigHash || cmd != d.cmd || !releaseCheckCredential(spec, credential) {
			t.Fatalf("old process disrupted: %+v", st)
		}
		for _, path := range []string{d.configPath(), d.lkgConfigPath()} {
			if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, old) {
				t.Fatalf("%s changed: %v", path, err)
			}
		}
	}
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	if res, err := d.ApplyState(ctx, spec); err != nil || !res.Applied || res.ConfigHash == initial.ConfigHash {
		t.Fatalf("retry: %+v %v", res, err)
	}
	spec.Inbounds = spec.Inbounds[1:]
	if !releaseCheckCredential(spec, credential) {
		t.Fatal("new inbound not listening")
	}
}
