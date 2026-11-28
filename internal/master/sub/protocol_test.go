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
		ib := model.Inbound{Protocol: proto.ProtocolShadowsocks, Port: 443, Settings: `{"method":"` + method + `","password":"server-key"}`}
		link := buildShareLink(ib, cl, "example.com", "", "test")
		encoded := strings.Split(strings.TrimPrefix(link, "ss://"), "@")[0]
		credential, err := base64.RawURLEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatal(err)
		}
		want := method + ":server-key"
		if !strings.Contains(method, "chacha20") {
			want += ":" + crypto.Shadowsocks2022UserKey(method, cl.Password)
		}
		if string(credential) != want {
			t.Fatalf("%s: unexpected credential", method)
		}
	}
}
