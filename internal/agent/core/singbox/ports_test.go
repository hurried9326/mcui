package singbox

import (
	"context"
	"errors"
	"net"
	"syscall"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestSingboxStartupFailureRestoresSafeAddition(t *testing.T) {
	ctx := context.Background()
	d := fakeDriver(t)
	spec := fakeSpec(t, "old-password")
	initial, err := d.ApplyState(ctx, spec)
	if err != nil {
		t.Fatal(err)
	}
	extra := fakeSpec(t, "new-password").Inbounds[0]
	extra.Tag = "fail-on-start"
	spec.Inbounds = append(spec.Inbounds, extra)
	t.Setenv("MCUI_SINGBOX_FAIL_START_TAG", extra.Tag)
	if res, err := d.ApplyState(ctx, spec); err == nil || res.Applied {
		t.Fatalf("unexpected success: %+v", res)
	}
	if st := d.Status(); st.ConfigHash != initial.ConfigHash || st.State != proto.CoreRunning || !checkCredential(spec, "old-password") {
		t.Fatalf("old listener not restored: %+v", st)
	}
	t.Setenv("MCUI_SINGBOX_FAIL_START_TAG", "")
	if res, err := d.ApplyState(ctx, spec); err != nil || !res.Applied || res.ConfigHash == initial.ConfigHash {
		t.Fatalf("retry: %+v %v", res, err)
	}
	spec.Inbounds = spec.Inbounds[1:]
	if !checkCredential(spec, "new-password") {
		t.Fatal("new listener unavailable after retry")
	}
}

func TestSingboxPortConflictStillRevokesCredentials(t *testing.T) {
	ctx := context.Background()
	d := fakeDriver(t)
	spec := fakeSpec(t, "old-password")
	if _, err := d.ApplyState(ctx, spec); err != nil {
		t.Fatal(err)
	}
	cmd := d.cmd
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	extra := spec.Inbounds[0]
	extra.Tag, extra.Port = "new", ln.Addr().(*net.TCPAddr).Port
	spec.Inbounds = append(spec.Inbounds, extra)
	if _, err := d.ApplyState(ctx, spec); !errors.Is(err, syscall.EADDRINUSE) {
		t.Fatalf("expected conflict, got %v", err)
	}
	if cmd != d.cmd || !checkCredential(spec, "old-password") {
		t.Fatal("old listener disrupted")
	}
	spec.Inbounds[0].Users = []proto.InboundUserSpec{{Email: "bob@example.com", Password: "replacement"}}
	if _, err := d.ApplyState(ctx, spec); err == nil {
		t.Fatal("unexpected success")
	}
	if d.Status().State != proto.CoreError || checkCredential(spec, "old-password") {
		t.Fatal("removed credential still active")
	}
	if err := d.RestoreLKG(ctx); err != nil {
		t.Fatal(err)
	}
	if d.Status().State == proto.CoreRunning || d.Start(ctx) == nil {
		t.Fatal("revoked config restored")
	}
}
