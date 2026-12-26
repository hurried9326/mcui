package sub

import (
	"encoding/base64"
	"net/url"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestClashVLESSXHTTPRoundTrip(t *testing.T) {
	ib := model.Inbound{
		Protocol:       proto.ProtocolVLESS,
		Port:           443,
		Settings:       `{"encryption":"client-params","decryption":"secret"}`,
		StreamSettings: `{"network":"xhttp","security":"tls","xhttpSettings":{"path":"/a:b","host":"cdn.example","mode":"packet-up"}}`,
	}
	cl := model.Client{UUID: "uuid"}
	cfg := buildClashConfig(ib, cl, "example.com", "", "xhttp")
	profile := BuildClashYAML(&SubscriptionBundle{LinkItems: []ShareLinkItem{{Protocol: ib.Protocol, ClashConfig: cfg}}}, nil)
	nodes, err := parseRemote([]byte(profile))
	if err != nil || len(nodes) != 1 || strings.Contains(profile, "secret") {
		t.Fatalf("unexpected XHTTP subscription: %v\n%s", err, profile)
	}
	fields := nodes[0].Clash
	x, _ := fields["xhttp-opts"].(map[string]any)
	if fields["encryption"] != "client-params" || fields["network"] != "xhttp" || fields["tls"] != true ||
		x["path"] != "/a:b" || x["host"] != "cdn.example" || x["mode"] != "packet-up" {
		t.Fatalf("lost XHTTP parameters: %+v", fields)
	}
	for _, protocol := range []proto.ProtocolType{proto.ProtocolTrojan, proto.ProtocolVMess} {
		ib.Protocol = protocol
		if buildClashConfig(ib, cl, "example.com", "", "test") != "" {
			t.Errorf("unexpected XHTTP output for %s", protocol)
		}
	}
}

func TestExtendedProtocolLinks(t *testing.T) {
	cl := model.Client{UUID: "uuid", Password: "client-password"}
	vless := model.Inbound{Protocol: proto.ProtocolVLESS, Port: 443, Settings: `{"decryption":"private","encryption":"public"}`, StreamSettings: `{"network":"tcp","security":"reality","realitySettings":{"fingerprint":"firefox","spiderX":"/test","shortIds":["1234","5678"]}}`}
	u, err := url.Parse(buildShareLink(vless, cl, "example.com", "", "test"))
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if q.Get("encryption") != "public" || q.Get("fp") != "firefox" || q.Get("spx") != "/test" || q.Get("sid") != "1234" {
		t.Fatalf("unexpected VLESS query: %v", q)
	}
	for _, method := range []string{"2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm", "2022-blake3-chacha20-poly1305"} {
		ib := model.Inbound{Protocol: proto.ProtocolShadowsocks, Port: 443, Settings: `{"method":"` + method + `","password":"server+/="}`}
		link := buildShareLink(ib, cl, "example.com", "", "test")
		parsed, err := url.Parse(link)
		if err != nil {
			t.Fatal(err)
		}
		if parsed.User == nil || parsed.User.Username() != method || !strings.Contains(link, "%2B") || !strings.Contains(link, "%2F") || !strings.Contains(link, "%3D") {
			t.Fatalf("%s: invalid SIP002 userinfo: %s", method, link)
		}
		password, present := parsed.User.Password()
		want := "server+/="
		if !strings.Contains(method, "chacha20") {
			want += ":" + crypto.Shadowsocks2022UserKey(method, cl.Password)
		}
		if !present || password != want {
			t.Fatalf("%s: unexpected credential", method)
		}
	}
	legacy := model.Inbound{Protocol: proto.ProtocolShadowsocks, Port: 443, Settings: `{"method":"aes-256-gcm"}`}
	legacyLink := buildShareLink(legacy, cl, "example.com", "", "test")
	userinfo := strings.Split(strings.TrimPrefix(legacyLink, "ss://"), "@")[0]
	decoded, err := base64.RawURLEncoding.DecodeString(userinfo)
	if err != nil || string(decoded) != "aes-256-gcm:client-password" {
		t.Fatal("legacy Shadowsocks link format changed")
	}

	cfg := buildClashConfig(vless, cl, "example.com", "xtls-rprx-vision", "test")
	if !strings.Contains(cfg, "encryption: 'public'") || !strings.Contains(cfg, "flow: xtls-rprx-vision") ||
		!strings.Contains(cfg, "reality-opts:") || strings.Contains(cfg, "private") || strings.Contains(cfg, "decryption") {
		t.Fatalf("incorrect VLESS Encryption output: %s", cfg)
	}
	vless.Settings = `{"decryption":"private"}`
	if buildClashConfig(vless, cl, "example.com", "", "test") != "" {
		t.Fatal("missing VLESS client parameters must not produce a plaintext proxy")
	}

	realityVLESS := model.Inbound{
		Protocol:       proto.ProtocolVLESS,
		Port:           443,
		Settings:       `{"decryption":"none","encryption":"none"}`,
		StreamSettings: `{"network":"grpc","security":"reality","grpcSettings":{"serviceName":"gun"},"realitySettings":{"publicKey":"pub+key=","serverNames":["www.microsoft.com"],"shortIds":["0123","abcd"],"fingerprint":"firefox"}}`,
	}
	vlessClash := buildClashConfig(realityVLESS, cl, "[2001:db8::1]", "xtls-rprx-vision", "node:1")
	for _, want := range []string{
		"- name: 'node:1'",
		"type: vless",
		"server: '2001:db8::1'",
		"network: grpc",
		"tls: true",
		"servername: www.microsoft.com",
		"client-fingerprint: firefox",
		"public-key: 'pub+key='",
		"short-id: '0123'",
		"support-x25519mlkem768: true",
		"grpc-service-name: gun",
	} {
		if !strings.Contains(vlessClash, want) {
			t.Fatalf("VLESS Clash config missing %q:\n%s", want, vlessClash)
		}
	}
	clashSubscription := BuildClashYAML(&SubscriptionBundle{
		LinkItems: []ShareLinkItem{{Protocol: proto.ProtocolVLESS, ClashConfig: vlessClash}},
	}, nil)
	if strings.Contains(clashSubscription, "encryption:") {
		t.Fatal("ordinary VLESS should omit encryption")
	}
	realityVLESS.Protocol = proto.ProtocolVMess
	vmessReality := buildClashConfig(realityVLESS, cl, "example.com", "", "vmess-reality")
	for _, want := range []string{"type: vmess", "tls: true", "reality-opts:", "public-key: 'pub+key='", "short-id: '0123'"} {
		if !strings.Contains(vmessReality, want) {
			t.Fatalf("VMess REALITY config missing %q:\n%s", want, vmessReality)
		}
	}
	if !strings.Contains(clashSubscription, "support-x25519mlkem768: true") {
		t.Fatalf("Clash subscription missing REALITY ML-KEM option:\n%s", clashSubscription)
	}

	vmessWS := model.Inbound{
		Protocol:       proto.ProtocolVMess,
		Port:           8443,
		StreamSettings: `{"network":"ws","security":"tls","tlsSettings":{"serverName":"cdn.example.com"},"wsSettings":{"path":"/ws","headers":{"Host":"ws.example.com"}}}`,
	}
	vmessClash := buildClashConfig(vmessWS, cl, "example.com", "", "vmess-ws")
	for _, want := range []string{"type: vmess", "alterId: 0", "cipher: auto", "network: ws", "tls: true", "servername: cdn.example.com", "path: /ws", "Host: ws.example.com"} {
		if !strings.Contains(vmessClash, want) {
			t.Fatalf("VMess Clash config missing %q:\n%s", want, vmessClash)
		}
	}

	ss2022 := model.Inbound{Protocol: proto.ProtocolShadowsocks, Port: 8388, Settings: `{"method":"2022-blake3-aes-128-gcm","password":"server+/="}`}
	ssClash := buildClashConfig(ss2022, cl, "example.com", "", "ss2022")
	wantSSPass := "password: 'server+/=:" + crypto.Shadowsocks2022UserKey("2022-blake3-aes-128-gcm", cl.Password) + "'"
	for _, want := range []string{"type: ss", "cipher: 2022-blake3-aes-128-gcm", wantSSPass, "udp: true", "udp-over-tcp: true"} {
		if !strings.Contains(ssClash, want) {
			t.Fatalf("SS2022 Clash config missing %q:\n%s", want, ssClash)
		}
	}
}
