package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"

	"github.com/hurried9326/mcui/pkg/mieru"
	"github.com/hurried9326/mcui/pkg/proto"
)

// Probe the rendered configuration, not the requested inbounds: some entries
// are omitted for lack of users, or are internal detours without a socket.
type listener struct {
	network string
	host    string
	port    int
}

func listeners(kind proto.CoreType, raw []byte) ([]listener, error) {
	var cfg struct {
		Inbounds []struct {
			Tag, Listen, Type, Protocol, Network string
			Port                                 int
			ListenPort                           int `json:"listen_port"`
			Settings                             struct {
				Network string
				UDP     bool
			}
			StreamSettings struct{ Network string }
		}
		PortBindings []struct {
			Protocol  string
			Port      int
			PortRange string
		}
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, err
	}
	var out []listener
	for _, ib := range cfg.Inbounds {
		protocol, port, network := ib.Type, ib.ListenPort, ib.Network
		if kind == proto.CoreXray {
			if ib.Tag == "mcui-api" {
				continue
			}
			protocol, port, network = ib.Protocol, ib.Port, ib.Settings.Network
		}
		if port == 0 {
			continue
		}
		host := ib.Listen
		if host != "" {
			ip, err := netip.ParseAddr(host)
			if err != nil {
				// Leave non-IP listeners (e.g. Unix sockets) to the core.
				continue
			}
			host = ip.Unmap().String()
		}
		tcp, udp := true, false
		switch proto.ProtocolType(protocol) {
		case proto.ProtocolHysteria2, proto.ProtocolTUIC:
			tcp, udp = false, true
		case proto.ProtocolNaive:
			udp = true // sing-box defaults to both HTTPS and HTTP/3.
		case proto.ProtocolSOCKS:
			udp = kind == proto.CoreXray && ib.Settings.UDP
		case proto.ProtocolShadowsocks:
			tcp, udp = !strings.EqualFold(network, "udp"), !strings.EqualFold(network, "tcp")
		}
		switch strings.ToLower(ib.StreamSettings.Network) {
		case "kcp", "mkcp", "quic", "hysteria":
			tcp, udp = false, true
		}
		if tcp {
			out = append(out, listener{"tcp", host, port})
		}
		if udp {
			out = append(out, listener{"udp", host, port})
		}
	}
	for _, b := range cfg.PortBindings {
		start, end, err := mieru.ParsePortRange(b.PortRange, b.Port)
		if err != nil {
			return nil, err
		}
		for port := start; port <= end; port++ {
			out = append(out, listener{strings.ToLower(b.Protocol), "", port})
		}
	}
	return out, nil
}

// CheckInboundPorts never treats a stopped core's LKG as proof of ownership.
// Only skip sockets from the exact configuration known to be running.
func CheckInboundPorts(ctx context.Context, kind proto.CoreType, candidate, lkg []byte, running bool, hash string) error {
	wanted, err := listeners(kind, candidate)
	if err != nil {
		return fmt.Errorf("%s read candidate listeners: %w", kind, err)
	}
	type binding struct {
		network string
		port    int
	}
	active := make(map[binding]string)
	if running && len(lkg) != 0 {
		sum := sha256.Sum256(lkg)
		if hash == hex.EncodeToString(sum[:16]) {
			old, err := listeners(kind, lkg)
			if err != nil {
				return fmt.Errorf("%s read active listeners: %w", kind, err)
			}
			for _, socket := range old {
				active[binding{socket.network, socket.port}] = socket.host
			}
		}
	}
	for _, socket := range wanted {
		// A wildcard and a specific IP cannot reliably be probed side by side.
		if host, ok := active[binding{socket.network, socket.port}]; ok && overlaps(host, socket.host) {
			continue
		}
		if err := socket.probe(ctx); err != nil {
			return fmt.Errorf("%s inbound port check: %w", kind, err)
		}
	}
	return nil
}

func overlaps(a, b string) bool {
	if a == b || a == "" || b == "" || a == "::" || b == "::" {
		return true
	}
	return (a == "0.0.0.0" || b == "0.0.0.0") && !strings.Contains(a+b, ":")
}

// CheckUDPRange checks Tsubasa's single validated server range when there is
// no active listener. A zero end means a single port.
func CheckUDPRange(ctx context.Context, host string, start, end int) error {
	for port := start; port <= max(start, end); port++ {
		if err := (listener{"udp", host, port}).probe(ctx); err != nil {
			return fmt.Errorf("tsubasa inbound port check: %w", err)
		}
	}
	return nil
}

// A probe is not a reservation. Close immediately; never hold an entire range.
func (s listener) probe(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	addr := net.JoinHostPort(s.host, strconv.Itoa(s.port))
	var lc net.ListenConfig
	if s.network == "udp" {
		pc, err := lc.ListenPacket(ctx, s.network, addr)
		if err != nil {
			return err
		}
		return pc.Close()
	}
	ln, err := lc.Listen(ctx, s.network, addr)
	if err != nil {
		return err
	}
	return ln.Close()
}
