package netutil

import (
	"strings"

	"github.com/hurried9326/mcui/pkg/proto"
)

// InboundNetworks maps proxy protocol and transport to actual listening sockets,
// not the types of traffic a client can forward through the proxy.
func InboundNetworks(kind proto.CoreType, protocol proto.ProtocolType, transport, network string, socksUDP bool) (tcp, udp bool) {
	if kind == proto.CoreXray {
		switch strings.ToLower(transport) {
		case "kcp", "mkcp", "quic", "hysteria":
			return false, true
		}
	}
	switch protocol {
	case proto.ProtocolMieru:
		udp = strings.EqualFold(transport, "udp")
		return !udp, udp
	case proto.ProtocolTsubasa, proto.ProtocolHysteria2, proto.ProtocolTUIC:
		return false, true
	case proto.ProtocolNaive:
		return true, true // HTTPS and HTTP/3
	case proto.ProtocolSOCKS:
		return true, kind == proto.CoreXray && socksUDP
	case proto.ProtocolShadowsocks:
		return !strings.EqualFold(network, "udp"), !strings.EqualFold(network, "tcp")
	default:
		return true, false
	}
}
