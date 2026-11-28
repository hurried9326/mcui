package sub

import (
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/proto"
	"net/url"
	"testing"
)

func TestMieruShareLink(t *testing.T) {
	ib := model.Inbound{Protocol: proto.ProtocolMieru, Port: 1234, Settings: `{"portRange":"1000-1005","mtu":1400,"multiplexing":"MULTIPLEXING_HIGH","handshakeMode":"HANDSHAKE_NO_WAIT","clientTrafficPattern":"CCoQARoECAEQCiIY"}`, StreamSettings: `{"network":"udp"}`}
	cl := model.Client{Email: "alice@home", Password: "p:@/?#"}
	u, err := url.Parse(buildShareLink(ib, cl, "example.com", "", "测试"))
	if err != nil {
		t.Fatal(err)
	}
	pwd, _ := u.User.Password()
	if u.Scheme != "mierus" || u.User.Username() != cl.Email || pwd != cl.Password || u.Query().Get("port") != "1000-1005" || u.Query().Get("protocol") != "UDP" || u.Query().Get("multiplexing") != "MULTIPLEXING_HIGH" || u.Query().Get("traffic-pattern") != "CCoQARoECAEQCiIY" {
		t.Fatalf("unexpected URL %s", u.String())
	}
}
