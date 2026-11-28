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
}
