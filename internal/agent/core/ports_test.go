package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"slices"
	"syscall"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestRenderedListeners(t *testing.T) {
	for _, tc := range []struct {
		kind proto.CoreType
		raw  string
		want []listener
	}{
		{proto.CoreXray, `{"inbounds":[{"tag":"mcui-api","port":9000},{"protocol":"socks","port":10,"settings":{"udp":true}},{"protocol":"shadowsocks","port":11,"settings":{"network":"udp"}},{"protocol":"vless","port":12,"streamSettings":{"network":"kcp"}}]}`, []listener{{"tcp", "", 10}, {"udp", "", 10}, {"udp", "", 11}, {"udp", "", 12}}},
		{proto.CoreSingbox, `{"inbounds":[{"type":"shadowsocks"},{"type":"shadowtls","listen_port":20},{"type":"hysteria2","listen_port":21},{"type":"tuic","listen_port":22},{"type":"shadowsocks","listen_port":23},{"type":"shadowsocks","network":"tcp","listen_port":24}]}`, []listener{{"tcp", "", 20}, {"udp", "", 21}, {"udp", "", 22}, {"tcp", "", 23}, {"udp", "", 23}, {"tcp", "", 24}}},
		{proto.CoreMita, `{"portBindings":[{"protocol":"TCP","port":30},{"protocol":"UDP","portRange":"31-32"}]}`, []listener{{"tcp", "", 30}, {"udp", "", 31}, {"udp", "", 32}}},
	} {
		got, err := listeners(tc.kind, []byte(tc.raw))
		if err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("%s listeners = %v, %v; want %v", tc.kind, got, err, tc.want)
		}
	}
}

func TestProbeOwnershipAndUDP(t *testing.T) {
	ctx := context.Background()
	pc, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	port := pc.LocalAddr().(*net.UDPAddr).Port
	cfg := []byte(fmt.Sprintf(`{"inbounds":[{"type":"tuic","listen":"127.0.0.1","listen_port":%d}]}`, port))
	sum := sha256.Sum256(cfg)
	hash := hex.EncodeToString(sum[:16])
	check := func(running bool, h string) error {
		return CheckInboundPorts(ctx, proto.CoreSingbox, cfg, cfg, running, h)
	}
	if err := check(true, hash); err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{check(false, hash), check(true, "bad-hash"), ProbeInbound(ctx, proto.InboundPortProbe{Listen: "127.0.0.1", Start: port - 1, End: port, UDP: true})} {
		if !errors.Is(err, syscall.EADDRINUSE) {
			t.Fatalf("expected UDP conflict: %v", err)
		}
	}
	if err := (listener{"tcp", "127.0.0.1", port}).probe(ctx); errors.Is(err, syscall.EADDRINUSE) {
		t.Skip("unrelated TCP service on same ephemeral port")
	} else if err != nil {
		t.Fatal(err)
	}
}

func TestProbeIPv6(t *testing.T) {
	ln, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		t.Skip(err)
	}
	defer ln.Close()
	if err := (listener{"tcp", "::1", ln.Addr().(*net.TCPAddr).Port}).probe(context.Background()); !errors.Is(err, syscall.EADDRINUSE) {
		t.Fatalf("expected IPv6 conflict, got %v", err)
	}
}
