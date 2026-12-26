package singbox

import (
	"context"
	"errors"
	"net"
	"syscall"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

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
