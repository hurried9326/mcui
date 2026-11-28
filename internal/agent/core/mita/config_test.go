package mita

import (
	"encoding/json"
	"github.com/hurried9326/mcui/pkg/proto"
	"os"
	"path/filepath"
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

func TestRenderConfigAcceptsMatchingProfilesAndRejectsMixing(t *testing.T) {
	balanced := json.RawMessage(`{"profile":"balanced","mtu":1400,"multiplexing":"MULTIPLEXING_OFF","handshakeMode":"HANDSHAKE_NO_WAIT","trafficPattern":{"seed":42,"unlockAll":false,"nonce":{"type":"NONCE_TYPE_PRINTABLE","applyToAllUDPPacket":true,"minLen":4,"maxLen":8},"padding":{"maxMiddlePaddingLen":0,"maxEndPaddingLen":128}}}`)
	spec := proto.DesiredCoreSpec{CoreType: proto.CoreMita, Inbounds: []proto.InboundSpec{
		{Protocol: proto.ProtocolMieru, Port: 2000, Settings: balanced, StreamSettings: json.RawMessage(`{"network":"tcp"}`), Users: []proto.InboundUserSpec{{Email: "alice", Password: "secret"}}},
		{Protocol: proto.ProtocolMieru, Port: 3000, Settings: balanced, StreamSettings: json.RawMessage(`{"network":"tcp"}`), Users: []proto.InboundUserSpec{{Email: "bob", Password: "secret"}}},
	}}
	if _, _, err := RenderConfig(spec); err != nil {
		t.Fatalf("matching profile rejected: %v", err)
	}
	spec.Inbounds[0].Settings = json.RawMessage(`{"profile":"iplc","mtu":1400,"multiplexing":"MULTIPLEXING_OFF","handshakeMode":"HANDSHAKE_NO_WAIT"}`)
	if _, _, err := RenderConfig(spec); err == nil {
		t.Fatal("mixed Mieru profiles accepted")
	}
}

func TestMitaVersionAtLeast(t *testing.T) {
	for _, tc := range []struct {
		version string
		want    bool
	}{
		{version: "v3.27.9", want: false},
		{version: "v3.28.0", want: true},
		{version: "3.40.0", want: true},
		{version: "unknown", want: false},
	} {
		if got := mitaVersionAtLeast(tc.version, "3.28.0"); got != tc.want {
			t.Errorf("mitaVersionAtLeast(%q) = %v, want %v", tc.version, got, tc.want)
		}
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

func TestMetricsSnapshotReplacesPreviousFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "metrics-snapshot.json")
	for _, value := range []string{`{"alice":{"up":1,"down":2}}`, `{"alice":{"up":3,"down":4}}`} {
		if err := writeMetricsSnapshot(dir, []byte(value)); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(path)
		if err != nil || string(got) != value {
			t.Fatalf("snapshot %q, %v; want %q", got, err, value)
		}
	}
}
