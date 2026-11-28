package xray

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/crypto"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestSS2022Configuration(t *testing.T) {
	for _, method := range []string{"2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm", "2022-blake3-chacha20-poly1305"} {
		t.Run(method, func(t *testing.T) {
			settings, _ := json.Marshal(map[string]string{"method": method, "password": "server-key"})
			ib := proto.InboundSpec{Protocol: proto.ProtocolShadowsocks, Settings: settings, Users: []proto.InboundUserSpec{{Email: "alice", Password: "client-password"}}}
			entry, err := renderInbound(ib)
			if err != nil {
				t.Fatal(err)
			}
			got := entry["settings"].(map[string]any)
			if method == "2022-blake3-chacha20-poly1305" {
				if _, ok := got["clients"]; ok {
					t.Fatal("ChaCha must use single-user configuration")
				}
				ib.Users = nil
				raw, _, err := RenderConfig(proto.DesiredCoreSpec{Inbounds: []proto.InboundSpec{ib}}, 12345)
				if err != nil {
					t.Fatal(err)
				}
				var config FullConfig
				if err := json.Unmarshal(raw, &config); err != nil {
					t.Fatal(err)
				}
				if len(config.Inbounds) != 1 {
					t.Fatal("empty ChaCha inbound must not be active")
				}
			} else {
				clients := got["clients"].([]map[string]any)
				if clients[0]["password"] != crypto.Shadowsocks2022UserKey(method, "client-password") {
					t.Fatal("user key does not match subscription key")
				}
				if _, ok := clients[0]["method"]; ok {
					t.Fatal("SS2022 user cannot set method")
				}
			}
		})
	}
}
