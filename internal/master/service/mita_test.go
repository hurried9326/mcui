package service

import (
	"context"
	"encoding/json"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/proto"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestMitaReleaseCatalogAndChecksum(t *testing.T) {
	s := NewCoreService(nil, nil)
	s.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body := `[{"tag_name":"v3.0.0"},{"tag_name":"v4.0.0","prerelease":true}]`
		if r.URL.Path == "/sha" {
			body = strings.Repeat("a", 64) + "  mita.tar.gz\n"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})}
	s.SetMitaReleasesURLForTest("https://example.test/releases")
	versions, err := s.ListAvailableVersions(context.Background(), proto.CoreMita, false)
	if err != nil || len(versions) != 1 || versions[0] != "v3.0.0" {
		t.Fatalf("versions %v %v", versions, err)
	}
	asset, err := MitaAssetName("linux", "arm64", "v3.0.0")
	if err != nil || asset != "mita_3.0.0_linux_arm64.tar.gz" {
		t.Fatalf("asset %s %v", asset, err)
	}
	sum, err := s.fetchMitaSHA256(context.Background(), "https://example.test/sha")
	if err != nil || sum != strings.Repeat("a", 64) {
		t.Fatalf("checksum %s %v", sum, err)
	}
}
func TestMieruInboundValidation(t *testing.T) {
	in := InboundInput{NodeID: 1, CoreType: proto.CoreMita, Protocol: proto.ProtocolMieru, Port: 1000, Settings: json.RawMessage(`{"portRange":"1000-1005","mtu":1280}`), StreamSettings: json.RawMessage(`{"network":"udp"}`)}
	if err := validateInboundInput(in); err != nil {
		t.Fatal(err)
	}
	in.Protocol = proto.ProtocolVLESS
	if err := validateInboundInput(in); err == nil {
		t.Fatal("expected mismatch")
	}
	in.Protocol = proto.ProtocolMieru
	in.Settings = json.RawMessage(`{"portRange":"2000-1000"}`)
	if err := validateInboundInput(in); err == nil {
		t.Fatal("expected invalid range")
	}
}

func TestMieruPortRangeConflicts(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err = db.AutoMigrate(&model.Inbound{}); err != nil {
		t.Fatal(err)
	}
	existing := model.Inbound{NodeID: 1, CoreType: proto.CoreMita, Port: 1000, Protocol: proto.ProtocolMieru, Settings: `{"portRange":"1000-1010"}`, StreamSettings: `{"network":"tcp"}`}
	if err = db.Create(&existing).Error; err != nil {
		t.Fatal(err)
	}
	svc := NewInboundService(db, nil)
	for _, tc := range []struct {
		port     int
		settings string
		conflict bool
	}{{1005, `{}`, true}, {999, `{"portRange":"999-1000"}`, true}, {1011, `{}`, false}} {
		in := InboundInput{NodeID: 1, CoreType: proto.CoreMita, Port: tc.port, Protocol: proto.ProtocolMieru, Settings: json.RawMessage(tc.settings)}
		err := svc.checkPortConflicts(in, 0)
		if (err != nil) != tc.conflict {
			t.Fatalf("port %d: %v", tc.port, err)
		}
	}
}
