package api

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/hurried9326/mcui/pkg/netutil"
	"github.com/hurried9326/mcui/pkg/proto"
)

var probeSem = make(chan struct{}, 8)

func acquireProbeSlot(ctx context.Context) error {
	waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	select {
	case probeSem <- struct{}{}:
		return nil
	case <-waitCtx.Done():
		return errors.New("too many concurrent probe requests")
	}
}

func releaseProbeSlot() {
	<-probeSem
}

func (s *Server) handleProbeReality(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req proto.RealityProbeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	res := ProbeReality(r.Context(), req)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.RealityProbeResponse]{Success: true, Obj: res})
}

func (s *Server) handleProbeOutbound(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 256<<10)
	var req proto.OutboundProbeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	res := ProbeOutbound(r.Context(), req)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.OutboundProbeResponse]{Success: true, Obj: res})
}

// ProbeReality performs a real TLS 1.3 handshake to a REALITY target and reports
// latency, negotiated protocol, and certificate metadata.
func ProbeReality(ctx context.Context, req proto.RealityProbeRequest) proto.RealityProbeResponse {
	target := strings.TrimSpace(req.Target)
	if target == "" {
		return proto.RealityProbeResponse{Error: "target is required"}
	}
	if err := acquireProbeSlot(ctx); err != nil {
		return proto.RealityProbeResponse{Target: target, Error: err.Error()}
	}
	defer releaseProbeSlot()
	host, port, err := splitTargetHostPort(target, "443")
	if err != nil {
		return proto.RealityProbeResponse{Target: target, Error: err.Error()}
	}
	addr := net.JoinHostPort(host, port)
	sni := strings.TrimSpace(req.ServerName)
	if sni == "" {
		sni = host
	}
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 || timeout > 15*time.Second {
		timeout = 6 * time.Second
	}
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	dialer := &tls.Dialer{
		NetDialer: netutil.NewSafeDialer(timeout, netutil.StrictPolicy()),
		Config: &tls.Config{
			ServerName: sni,
			MinVersion: tls.VersionTLS13,
			NextProtos: []string{"h2", "http/1.1"},
		},
	}

	start := time.Now()
	conn, dialErr := dialer.DialContext(probeCtx, "tcp", addr)
	latency := int(time.Since(start).Milliseconds())
	if dialErr != nil {
		return proto.RealityProbeResponse{
			Target:     addr,
			ServerName: sni,
			OK:         false,
			LatencyMs:  latency,
			Error:      dialErr.Error(),
		}
	}
	defer conn.Close()

	tlsConn, ok := conn.(*tls.Conn)
	if !ok {
		return proto.RealityProbeResponse{
			Target:     addr,
			ServerName: sni,
			OK:         false,
			LatencyMs:  latency,
			Error:      "unexpected non-TLS connection",
		}
	}
	state := tlsConn.ConnectionState()
	res := proto.RealityProbeResponse{
		Target:     addr,
		ServerName: sni,
		OK:         state.Version == tls.VersionTLS13,
		LatencyMs:  latency,
		TLSVersion: tlsVersionName(state.Version),
		ALPN:       state.NegotiatedProtocol,
	}
	if len(state.PeerCertificates) > 0 {
		cert := state.PeerCertificates[0]
		res.CertSubject = cert.Subject.CommonName
		res.CertIssuer = cert.Issuer.CommonName
	}
	if !res.OK {
		res.Error = fmt.Sprintf("TLS version %s is below TLS 1.3", res.TLSVersion)
	}
	return res
}

// ProbeOutbound tests connectivity and round-trip latency for an Xray or sing-box outbound.
func ProbeOutbound(ctx context.Context, req proto.OutboundProbeRequest) proto.OutboundProbeResponse {
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "tcp"
	}
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 || timeout > 15*time.Second {
		timeout = 6 * time.Second
	}
	targetURL := strings.TrimSpace(req.TargetURL)
	if targetURL == "" {
		targetURL = "https://www.gstatic.com/generate_204"
	} else if _, err := netutil.ValidateExternalURL(targetURL, false); err != nil {
		return proto.OutboundProbeResponse{Tag: req.Tag, Mode: mode, Error: fmt.Sprintf("invalid probe targetUrl: %v", err)}
	}
	if err := acquireProbeSlot(ctx); err != nil {
		return proto.OutboundProbeResponse{Tag: req.Tag, Mode: mode, Error: err.Error()}
	}
	defer releaseProbeSlot()

	var ob map[string]any
	if err := json.Unmarshal(req.Outbound, &ob); err != nil || ob == nil {
		return proto.OutboundProbeResponse{Tag: req.Tag, Mode: mode, Error: "invalid outbound JSON"}
	}

	protoName := strings.ToLower(strings.TrimSpace(firstNonEmptyStr(ob, "protocol", "type")))
	tag := strings.TrimSpace(req.Tag)
	if tag == "" {
		tag = strings.TrimSpace(firstNonEmptyStr(ob, "tag"))
	}

	switch protoName {
	case "blackhole", "block":
		return proto.OutboundProbeResponse{Tag: tag, Mode: mode, OK: true, Target: "blackhole", LatencyMs: 0}
	case "dns", "loopback":
		return proto.OutboundProbeResponse{Tag: tag, Mode: mode, OK: true, Target: protoName, LatencyMs: 0}
	case "freedom", "direct":
		return probeDirect(ctx, tag, mode, targetURL, timeout)
	}

	host, port, user, pass, useTLS, sni, allowInsecure := extractOutboundEndpoint(ob, protoName)
	if host == "" || port <= 0 {
		return proto.OutboundProbeResponse{
			Tag:   tag,
			Mode:  mode,
			OK:    false,
			Error: fmt.Sprintf("unable to determine server endpoint for %s outbound", protoName),
		}
	}
	addr := net.JoinHostPort(host, strconv.Itoa(port))

	if mode == "http" && (protoName == "http" || protoName == "https") {
		return probeViaHTTPProxy(ctx, tag, addr, user, pass, useTLS || protoName == "https", sni, allowInsecure, targetURL, timeout)
	}
	if mode == "http" && protoName == "socks" {
		return probeViaSOCKS5(ctx, tag, addr, user, pass, targetURL, timeout)
	}

	// For UDP-native protocols (wireguard / hysteria / hysteria2 / tuic), test DNS + safe IP policy + UDP probe.
	if protoName == "wireguard" || protoName == "hysteria" || protoName == "hysteria2" || protoName == "tuic" {
		probeCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		start := time.Now()
		udpConn, err := netutil.NewSafeDialer(timeout, netutil.StrictPolicy()).DialContext(probeCtx, "udp", addr)
		if err != nil {
			return proto.OutboundProbeResponse{Tag: tag, Mode: "udp", Target: addr, OK: false, LatencyMs: int(time.Since(start).Milliseconds()), Error: err.Error()}
		}
		defer udpConn.Close()
		_ = udpConn.SetDeadline(time.Now().Add(minDuration(timeout, 300*time.Millisecond)))
		if _, werr := udpConn.Write([]byte{0}); werr != nil {
			return proto.OutboundProbeResponse{Tag: tag, Mode: "udp", Target: addr, OK: false, LatencyMs: int(time.Since(start).Milliseconds()), Error: werr.Error()}
		}
		var buf [64]byte
		if _, rerr := udpConn.Read(buf[:]); rerr != nil {
			if ne, ok := rerr.(net.Error); !ok || !ne.Timeout() {
				return proto.OutboundProbeResponse{Tag: tag, Mode: "udp", Target: addr, OK: false, LatencyMs: int(time.Since(start).Milliseconds()), Error: rerr.Error()}
			}
		}
		return proto.OutboundProbeResponse{Tag: tag, Mode: "udp", Target: addr, OK: true, LatencyMs: int(time.Since(start).Milliseconds())}
	}

	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	if mode == "http" && useTLS {
		if sni == "" {
			sni = host
		}
		dialer := &tls.Dialer{
			NetDialer: netutil.NewSafeDialer(timeout, netutil.StrictPolicy()),
			Config:    &tls.Config{ServerName: sni, InsecureSkipVerify: allowInsecure, MinVersion: tls.VersionTLS12},
		}
		conn, err := dialer.DialContext(probeCtx, "tcp", addr)
		latency := int(time.Since(start).Milliseconds())
		if err != nil {
			return proto.OutboundProbeResponse{Tag: tag, Mode: "tls", Target: addr, OK: false, LatencyMs: latency, Error: err.Error()}
		}
		_ = conn.Close()
		return proto.OutboundProbeResponse{Tag: tag, Mode: "tls", Target: addr, OK: true, LatencyMs: latency}
	}

	conn, err := netutil.NewSafeDialer(timeout, netutil.StrictPolicy()).DialContext(probeCtx, "tcp", addr)
	latency := int(time.Since(start).Milliseconds())
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "tcp", Target: addr, OK: false, LatencyMs: latency, Error: err.Error()}
	}
	_ = conn.Close()
	return proto.OutboundProbeResponse{Tag: tag, Mode: "tcp", Target: addr, OK: true, LatencyMs: latency}
}

func probeDirect(ctx context.Context, tag, mode, targetURL string, timeout time.Duration) proto.OutboundProbeResponse {
	u, err := netutil.ValidateExternalURL(targetURL, false)
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: mode, Target: targetURL, Error: err.Error()}
	}
	if mode == "http" {
		client := netutil.NewSafeHTTPClient(timeout, netutil.StrictPolicy(), false)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: targetURL, Error: err.Error()}
		}
		start := time.Now()
		resp, err := client.Do(req)
		latency := int(time.Since(start).Milliseconds())
		if err != nil {
			return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: targetURL, LatencyMs: latency, Error: err.Error()}
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		ok := resp.StatusCode >= 200 && resp.StatusCode < 400
		errMsg := ""
		if !ok {
			errMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: targetURL, OK: ok, LatencyMs: latency, StatusCode: resp.StatusCode, Error: errMsg}
	}
	defaultPort := "443"
	if u.Scheme == "http" {
		defaultPort = "80"
	}
	host, port, err := splitTargetHostPort(u.Host, defaultPort)
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "tcp", Target: u.Host, Error: err.Error()}
	}
	addr := net.JoinHostPort(host, port)
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	conn, err := netutil.NewSafeDialer(timeout, netutil.StrictPolicy()).DialContext(probeCtx, "tcp", addr)
	latency := int(time.Since(start).Milliseconds())
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "tcp", Target: addr, LatencyMs: latency, Error: err.Error()}
	}
	_ = conn.Close()
	return proto.OutboundProbeResponse{Tag: tag, Mode: "tcp", Target: addr, OK: true, LatencyMs: latency}
}

func probeViaHTTPProxy(ctx context.Context, tag, proxyAddr, user, pass string, useTLS bool, sni string, allowInsecure bool, targetURL string, timeout time.Duration) proto.OutboundProbeResponse {
	if _, err := netutil.ValidateExternalURL(targetURL, false); err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: proxyAddr, Error: err.Error()}
	}
	scheme := "http"
	if useTLS {
		scheme = "https"
	}
	pu := &url.URL{Scheme: scheme, Host: proxyAddr}
	if user != "" {
		pu.User = url.UserPassword(user, pass)
	}
	tr := &http.Transport{
		Proxy:               http.ProxyURL(pu),
		DialContext:         netutil.NewSafeDialer(timeout, netutil.StrictPolicy()).DialContext,
		TLSHandshakeTimeout: timeout,
	}
	if useTLS {
		tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: allowInsecure}
		if sni != "" {
			tlsCfg.ServerName = sni
		}
		tr.TLSClientConfig = tlsCfg
	}
	defer tr.CloseIdleConnections()
	client := &http.Client{
		Transport: tr,
		Timeout:   timeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return netutil.ErrRedirectBlocked
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: proxyAddr, Error: err.Error()}
	}
	start := time.Now()
	resp, err := client.Do(req)
	latency := int(time.Since(start).Milliseconds())
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: proxyAddr, LatencyMs: latency, Error: err.Error()}
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	ok := resp.StatusCode >= 200 && resp.StatusCode < 400
	errMsg := ""
	if !ok {
		errMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	return proto.OutboundProbeResponse{
		Tag:        tag,
		Mode:       "http",
		Target:     proxyAddr,
		OK:         ok,
		LatencyMs:  latency,
		StatusCode: resp.StatusCode,
		Error:      errMsg,
	}
}

func probeViaSOCKS5(ctx context.Context, tag, proxyAddr, user, pass, targetURL string, timeout time.Duration) proto.OutboundProbeResponse {
	if _, err := netutil.ValidateExternalURL(targetURL, false); err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: proxyAddr, Error: err.Error()}
	}
	tr := &http.Transport{
		DialContext: func(dctx context.Context, _, addr string) (net.Conn, error) {
			return dialSOCKS5(dctx, proxyAddr, addr, user, pass, timeout)
		},
		TLSHandshakeTimeout: timeout,
	}
	defer tr.CloseIdleConnections()
	client := &http.Client{
		Transport: tr,
		Timeout:   timeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return netutil.ErrRedirectBlocked
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: proxyAddr, Error: err.Error()}
	}
	start := time.Now()
	resp, err := client.Do(req)
	latency := int(time.Since(start).Milliseconds())
	if err != nil {
		return proto.OutboundProbeResponse{Tag: tag, Mode: "http", Target: proxyAddr, LatencyMs: latency, Error: err.Error()}
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	ok := resp.StatusCode >= 200 && resp.StatusCode < 400
	errMsg := ""
	if !ok {
		errMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	return proto.OutboundProbeResponse{
		Tag:        tag,
		Mode:       "http",
		Target:     proxyAddr,
		OK:         ok,
		LatencyMs:  latency,
		StatusCode: resp.StatusCode,
		Error:      errMsg,
	}
}

func dialSOCKS5(ctx context.Context, proxyAddr, targetAddr, user, pass string, timeout time.Duration) (net.Conn, error) {
	conn, err := netutil.NewSafeDialer(timeout, netutil.StrictPolicy()).DialContext(ctx, "tcp", proxyAddr)
	if err != nil {
		return nil, err
	}
	stopCancel := context.AfterFunc(ctx, func() {
		_ = conn.Close()
	})
	defer stopCancel()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	methods := []byte{0x00}
	if user != "" {
		methods = []byte{0x02, 0x00}
	}
	greeting := append([]byte{0x05, byte(len(methods))}, methods...)
	if _, err := conn.Write(greeting); err != nil {
		_ = conn.Close()
		return nil, err
	}
	resp := make([]byte, 2)
	if _, err := io.ReadFull(conn, resp); err != nil || resp[0] != 0x05 {
		_ = conn.Close()
		return nil, errors.New("invalid SOCKS5 greeting response")
	}
	if resp[1] == 0x02 {
		if len(user) > 255 || len(pass) > 255 {
			_ = conn.Close()
			return nil, errors.New("SOCKS5 credentials too long")
		}
		auth := []byte{0x01, byte(len(user))}
		auth = append(auth, []byte(user)...)
		auth = append(auth, byte(len(pass)))
		auth = append(auth, []byte(pass)...)
		if _, err := conn.Write(auth); err != nil {
			_ = conn.Close()
			return nil, err
		}
		authResp := make([]byte, 2)
		if _, err := io.ReadFull(conn, authResp); err != nil || authResp[1] != 0x00 {
			_ = conn.Close()
			return nil, errors.New("SOCKS5 authentication failed")
		}
	} else if resp[1] != 0x00 {
		_ = conn.Close()
		return nil, fmt.Errorf("SOCKS5 unsupported auth method 0x%02x", resp[1])
	}

	host, portStr, err := net.SplitHostPort(targetAddr)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	portNum, err := strconv.Atoi(portStr)
	if err != nil || portNum < 1 || portNum > 65535 {
		_ = conn.Close()
		return nil, errors.New("invalid target port")
	}
	reqBuf := []byte{0x05, 0x01, 0x00}
	if ip := net.ParseIP(host); ip != nil {
		if ip4 := ip.To4(); ip4 != nil {
			reqBuf = append(reqBuf, 0x01)
			reqBuf = append(reqBuf, ip4...)
		} else {
			reqBuf = append(reqBuf, 0x04)
			reqBuf = append(reqBuf, ip.To16()...)
		}
	} else {
		if len(host) > 255 {
			_ = conn.Close()
			return nil, errors.New("target hostname too long")
		}
		reqBuf = append(reqBuf, 0x03, byte(len(host)))
		reqBuf = append(reqBuf, []byte(host)...)
	}
	reqBuf = append(reqBuf, byte(portNum>>8), byte(portNum&0xff))
	if _, err := conn.Write(reqBuf); err != nil {
		_ = conn.Close()
		return nil, err
	}
	hdr := make([]byte, 4)
	if _, err := io.ReadFull(conn, hdr); err != nil || hdr[1] != 0x00 {
		_ = conn.Close()
		return nil, fmt.Errorf("SOCKS5 connect failed (code %d)", hdr[1])
	}
	var discard int
	switch hdr[3] {
	case 0x01:
		discard = 4 + 2
	case 0x04:
		discard = 16 + 2
	case 0x03:
		lenBuf := make([]byte, 1)
		if _, err := io.ReadFull(conn, lenBuf); err != nil {
			_ = conn.Close()
			return nil, err
		}
		discard = int(lenBuf[0]) + 2
	default:
		_ = conn.Close()
		return nil, errors.New("unknown SOCKS5 address type")
	}
	if _, err := io.ReadFull(conn, make([]byte, discard)); err != nil {
		_ = conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

func extractPeerEndpoint(peers any) (string, int) {
	list, ok := peers.([]any)
	if !ok || len(list) == 0 {
		return "", 0
	}
	first, ok := list[0].(map[string]any)
	if !ok {
		return "", 0
	}
	if ep := firstNonEmptyStr(first, "endpoint"); ep != "" {
		if h, pStr, err := splitTargetHostPort(ep, "51820"); err == nil {
			p, _ := strconv.Atoi(pStr)
			return h, p
		}
	}
	if h := firstNonEmptyStr(first, "address", "server"); h != "" {
		p := intFromMap(first, "port", "server_port")
		if p == 0 {
			p = 51820
		}
		return h, p
	}
	return "", 0
}

func minDuration(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}

func extractOutboundEndpoint(ob map[string]any, protoName string) (host string, port int, user, pass string, useTLS bool, sni string, allowInsecure bool) {
	// sing-box flat fields
	if s := firstNonEmptyStr(ob, "server"); s != "" {
		host = s
		port = intFromMap(ob, "server_port", "port")
		user = firstNonEmptyStr(ob, "username")
		pass = firstNonEmptyStr(ob, "password")
		if tlsObj, ok := ob["tls"].(map[string]any); ok {
			if enabled, _ := tlsObj["enabled"].(bool); enabled {
				useTLS = true
			}
			if insecure, _ := tlsObj["insecure"].(bool); insecure {
				allowInsecure = true
			}
			sni = firstNonEmptyStr(tlsObj, "server_name", "serverName")
		}
		return
	}
	if h, p := extractPeerEndpoint(ob["peers"]); h != "" && p > 0 {
		host = h
		port = p
		return
	}

	// Xray nested settings
	settings, _ := ob["settings"].(map[string]any)
	stream, _ := ob["streamSettings"].(map[string]any)
	if stream != nil {
		sec := strings.ToLower(firstNonEmptyStr(stream, "security"))
		if sec == "tls" || sec == "reality" {
			useTLS = true
		}
		if tlsMap, ok := stream["tlsSettings"].(map[string]any); ok {
			sni = firstNonEmptyStr(tlsMap, "serverName")
			if insecure, _ := tlsMap["allowInsecure"].(bool); insecure {
				allowInsecure = true
			}
		}
		if sni == "" {
			if rMap, ok := stream["realitySettings"].(map[string]any); ok {
				sni = firstNonEmptyStr(rMap, "serverName")
			}
		}
	}
	if settings == nil {
		return
	}
	if vnext, ok := settings["vnext"].([]any); ok && len(vnext) > 0 {
		if first, ok := vnext[0].(map[string]any); ok {
			host = firstNonEmptyStr(first, "address")
			port = intFromMap(first, "port")
			return
		}
	}
	if servers, ok := settings["servers"].([]any); ok && len(servers) > 0 {
		if first, ok := servers[0].(map[string]any); ok {
			host = firstNonEmptyStr(first, "address")
			port = intFromMap(first, "port")
			if users, ok := first["users"].([]any); ok && len(users) > 0 {
				if u, ok := users[0].(map[string]any); ok {
					user = firstNonEmptyStr(u, "user")
					pass = firstNonEmptyStr(u, "pass")
				}
			}
			return
		}
	}
	if h, p := extractPeerEndpoint(settings["peers"]); h != "" && p > 0 {
		host = h
		port = p
		return
	}
	if addr := firstNonEmptyStr(settings, "address"); addr != "" {
		host = addr
		port = intFromMap(settings, "port")
		if port == 0 && protoName == "hysteria" {
			port = 443
		}
	}
	return
}

func splitTargetHostPort(target, defaultPort string) (string, string, error) {
	trimmed := strings.TrimSpace(target)
	if trimmed == "" {
		return "", "", errors.New("empty target")
	}
	if strings.Contains(trimmed, "://") {
		if u, err := url.Parse(trimmed); err == nil && u.Host != "" {
			trimmed = u.Host
		}
	}
	if h, p, err := net.SplitHostPort(trimmed); err == nil {
		return strings.Trim(h, "[]"), p, nil
	}
	// Bare IPv6 address without port
	if ip := net.ParseIP(strings.Trim(trimmed, "[]")); ip != nil {
		return ip.String(), defaultPort, nil
	}
	if strings.Contains(trimmed, ":") {
		return "", "", fmt.Errorf("invalid host:port %q", target)
	}
	return trimmed, defaultPort, nil
}

func tlsVersionName(v uint16) string {
	switch v {
	case tls.VersionTLS13:
		return "TLS 1.3"
	case tls.VersionTLS12:
		return "TLS 1.2"
	case tls.VersionTLS11:
		return "TLS 1.1"
	case tls.VersionTLS10:
		return "TLS 1.0"
	default:
		return fmt.Sprintf("0x%04x", v)
	}
}

func firstNonEmptyStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func intFromMap(m map[string]any, keys ...string) int {
	for _, k := range keys {
		switch v := m[k].(type) {
		case float64:
			if int(v) > 0 {
				return int(v)
			}
		case int:
			if v > 0 {
				return v
			}
		case string:
			if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n > 0 {
				return n
			}
		}
	}
	return 0
}
