package mita

import (
	"encoding/json"
	"github.com/hurried9326/mcui/pkg/proto"
	"strings"
	"testing"
)

func TestRenderConfigAggregatesAndRejectsConflicts(t *testing.T) {
	user := proto.InboundUserSpec{Email: "alice@example", Password: "secret"}
	spec := proto.DesiredCoreSpec{CoreType: proto.CoreMita, Inbounds: []proto.InboundSpec{
		{Protocol: proto.ProtocolMieru, Port: 2000, Settings: json.RawMessage(`{"mtu":1400}`), Users: []proto.InboundUserSpec{user}},
		{Protocol: proto.ProtocolMieru, Port: 3000, Settings: json.RawMessage(`{"portRange":"3000-3003","mtu":1400}`), StreamSettings: json.RawMessage(`{"network":"udp"}`), Users: []proto.InboundUserSpec{user}},
	}}
	raw, hash, err := RenderConfig(spec)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Users        []map[string]string `json:"users"`
		PortBindings []map[string]any    `json:"portBindings"`
	}
	if err = json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Users) != 1 || len(got.PortBindings) != 2 || got.PortBindings[1]["protocol"] != "UDP" || hash == "" {
		t.Fatalf("invalid config: %s", raw)
	}
	spec.Inbounds[1].Settings = json.RawMessage(`{"mtu":1500}`)
	if _, _, err = RenderConfig(spec); err == nil {
		t.Fatal("expected conflicting MTU rejection")
	}
}
func TestMetricsAndSafeRollback(t *testing.T) {
	got, err := parseMetrics([]byte(`{"user - alice":{"UploadBytes":12,"DownloadBytes":34},"traffic":{"UploadBytes":99}}`))
	if err != nil || got["alice"].Up != 12 || got["alice"].Down != 34 {
		t.Fatalf("metrics %v %v", got, err)
	}
	nested, err := parseMetrics([]byte(`{"traffic":{"UploadBytes":20},"users":{"alice":{"UploadBytes":12,"DownloadBytes":34}}}`))
	if err != nil || nested["alice"] != got["alice"] {
		t.Fatalf("nested metrics %v %v", nested, err)
	}

	old := []byte(`{"users":[{"name":"alice","password":"a"}]}`)
	if !safeRollback(old, old) {
		t.Fatal("same users should be safe")
	}
	if safeRollback(old, []byte(`{"users":[]}`)) || safeRollback(old, []byte(`{"users":[{"name":"alice","password":"b"}]}`)) {
		t.Fatal("rollback would restore revoked credentials")
	}
	if _, err := parseMetrics([]byte(strings.Repeat("x", 10))); err == nil {
		t.Fatal("invalid metrics accepted")
	}
}

func TestTrafficDeltaHandlesReset(t *testing.T) {
	previous := map[string]proto.TrafficCounter{"a": {Up: 100, Down: 200}, "b": {Up: 30, Down: 40}}
	current := map[string]proto.TrafficCounter{"a": {Up: 120, Down: 250}, "b": {Up: 3, Down: 7}, "c": {Up: 2, Down: 4}}
	got := trafficDelta(previous, current)
	for name, want := range map[string]proto.TrafficCounter{"a": {Up: 20, Down: 50}, "b": {Up: 3, Down: 7}, "c": {Up: 2, Down: 4}} {
		if got[name] != want {
			t.Fatalf("%s: got %+v want %+v", name, got[name], want)
		}
	}
}
