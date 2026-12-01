package sub

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestSingboxShareLinksClashAndJSON(t *testing.T) {
	cl := model.Client{
		Email:    "alice@example.com",
		UUID:     "01234567-89ab-cdef-0123-456789abcdef",
		Password: "pw:@/?#",
	}

	hy2 := model.Inbound{
		CoreType:       proto.CoreSingbox,
		Protocol:       proto.ProtocolHysteria2,
		Port:           8443,
		Settings:       `{"upMbps":50,"downMbps":200,"obfsType":"salamander","obfsPassword":"obfs!","hopPorts":"20000-30000"}`,
		StreamSettings: `{"network":"udp","security":"tls","tlsSettings":{"serverName":"hy2.example.com","insecure":true}}`,
	}
	hy2Link := buildShareLink(hy2, cl, "hy2.example.com", "", "hy2-node")
	u, err := url.Parse(hy2Link)
	if err != nil {
		t.Fatal(err)
	}
	if u.Scheme != "hysteria2" || u.Query().Get("obfs") != "salamander" || u.Query().Get("obfs-password") != "obfs!" || u.Query().Get("mport") != "20000-30000" || u.Query().Get("insecure") != "1" {
		t.Fatalf("unexpected hysteria2 URI: %s", hy2Link)
	}
	hy2Clash := buildClashConfig(hy2, cl, "hy2.example.com", "", "hy2-node")
	for _, want := range []string{"type: hysteria2", "ports: '20000-30000'", "up: '50 Mbps'", "down: '200 Mbps'", "obfs: salamander", "skip-cert-verify: true"} {
		if !strings.Contains(hy2Clash, want) {
			t.Fatalf("hysteria2 clash missing %q:\n%s", want, hy2Clash)
		}
	}

	tuic := model.Inbound{
		CoreType:       proto.CoreSingbox,
		Protocol:       proto.ProtocolTUIC,
		Port:           9443,
		Settings:       `{"congestionControl":"bbr","udpRelayMode":"quic","zeroRttHandshake":true}`,
		StreamSettings: `{"network":"udp","security":"tls","tlsSettings":{"serverName":"tuic.example.com"}}`,
	}
	tuicLink := buildShareLink(tuic, cl, "tuic.example.com", "", "tuic-node")
	tuicU, err := url.Parse(tuicLink)
	if err != nil {
		t.Fatal(err)
	}
	if tuicU.Scheme != "tuic" || tuicU.User.Username() != cl.UUID || tuicU.Query().Get("congestion_control") != "bbr" || tuicU.Query().Get("udp_relay_mode") != "quic" {
		t.Fatalf("unexpected tuic URI: %s", tuicLink)
	}
	tuicClash := buildClashConfig(tuic, cl, "tuic.example.com", "", "tuic-node")
	for _, want := range []string{"type: tuic", "congestion-controller: bbr", "udp-relay-mode: quic", "reduce-rtt: true"} {
		if !strings.Contains(tuicClash, want) {
			t.Fatalf("tuic clash missing %q:\n%s", want, tuicClash)
		}
	}

	anytls := model.Inbound{
		CoreType:       proto.CoreSingbox,
		Protocol:       proto.ProtocolAnyTLS,
		Port:           10443,
		StreamSettings: `{"network":"tcp","security":"tls","tlsSettings":{"serverName":"any.example.com","selfSigned":true}}`,
	}
	anyLink := buildShareLink(anytls, cl, "any.example.com", "", "any-node")
	anyU, err := url.Parse(anyLink)
	if err != nil {
		t.Fatal(err)
	}
	if anyU.Scheme != "anytls" || anyU.Query().Get("sni") != "any.example.com" || anyU.Query().Get("insecure") != "1" {
		t.Fatalf("unexpected anytls URI: %s", anyLink)
	}
	anyClash := buildClashConfig(anytls, cl, "any.example.com", "", "any-node")
	for _, want := range []string{"type: anytls", "sni: any.example.com", "skip-cert-verify: true"} {
		if !strings.Contains(anyClash, want) {
			t.Fatalf("anytls clash missing %q:\n%s", want, anyClash)
		}
	}

	ssKey, _ := crypto.RandomBase64(16)
	ssST := model.Inbound{
		CoreType:       proto.CoreSingbox,
		Protocol:       proto.ProtocolShadowsocks,
		Port:           11443,
		Settings:       `{"method":"2022-blake3-aes-128-gcm","password":"` + ssKey + `"}`,
		StreamSettings: `{"network":"tcp","security":"shadowtls","shadowtlsSettings":{"version":3,"handshakeServer":"gateway.icloud.com"}}`,
	}
	ssLink := buildShareLink(ssST, cl, "ss.example.com", "", "ss-st-node")
	if !strings.Contains(ssLink, "plugin=shadow-tls") {
		t.Fatalf("expected shadow-tls plugin in ss URI: %s", ssLink)
	}
	ssClash := buildClashConfig(ssST, cl, "ss.example.com", "", "ss-st-node")
	for _, want := range []string{"type: ss", "plugin: shadow-tls", "host: gateway.icloud.com", "version: 3"} {
		if !strings.Contains(ssClash, want) {
			t.Fatalf("ss shadowtls clash missing %q:\n%s", want, ssClash)
		}
	}

	bundle := &SubscriptionBundle{
		Client: cl,
		LinkItems: []ShareLinkItem{
			{Protocol: proto.ProtocolHysteria2, Link: hy2Link, ClashConfig: hy2Clash},
			{Protocol: proto.ProtocolTUIC, Link: tuicLink, ClashConfig: tuicClash},
			{Protocol: proto.ProtocolAnyTLS, Link: anyLink, ClashConfig: anyClash},
		},
	}
	bundle.SingboxItems = append(bundle.SingboxItems, buildSingboxOutbounds(hy2, cl, "hy2.example.com", "", "hy2-node")...)
	bundle.SingboxItems = append(bundle.SingboxItems, buildSingboxOutbounds(tuic, cl, "tuic.example.com", "", "tuic-node")...)
	bundle.SingboxItems = append(bundle.SingboxItems, buildSingboxOutbounds(anytls, cl, "any.example.com", "", "any-node")...)
	bundle.SingboxItems = append(bundle.SingboxItems, buildSingboxOutbounds(ssST, cl, "ss.example.com", "", "ss-st-node")...)

	clashYAML := BuildClashYAML(bundle, map[string]bool{"tuic": true})
	if strings.Contains(clashYAML, "type: tuic") {
		t.Fatalf("expected skipped tuic omitted from Clash YAML:\n%s", clashYAML)
	}
	if !strings.Contains(clashYAML, "type: hysteria2") || !strings.Contains(clashYAML, "type: anytls") {
		t.Fatalf("expected hysteria2 and anytls in Clash YAML:\n%s", clashYAML)
	}

	rawSB, err := BuildSingboxConfig(bundle, map[string]bool{"tuic": true})
	if err != nil {
		t.Fatal(err)
	}
	var sbCfg map[string]any
	if err := json.Unmarshal(rawSB, &sbCfg); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawSB), `"type": "tuic"`) {
		t.Fatalf("expected skipped tuic omitted from sing-box config:\n%s", string(rawSB))
	}
	for _, want := range []string{`"type": "hysteria2"`, `"type": "anytls"`, `"type": "shadowtls"`, `"type": "selector"`} {
		if !strings.Contains(string(rawSB), want) {
			t.Fatalf("sing-box config missing %s:\n%s", want, string(rawSB))
		}
	}
}
