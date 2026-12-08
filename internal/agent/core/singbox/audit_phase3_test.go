package singbox

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase3SingboxRenderRejectsMalformedDNSJSON(t *testing.T) {
	if _, _, err := RenderConfig(proto.DesiredCoreSpec{
		CoreType: proto.CoreSingbox,
		DNS:      json.RawMessage(`{"servers":[`),
	}, RenderOptions{}); err == nil {
		t.Fatal("expected malformed DNS JSON to fail rendering")
	}
}
