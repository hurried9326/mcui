package service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
)

func TestSingboxReleaseCatalogAndAssetDigest(t *testing.T) {
	s := NewCoreService(nil, nil)
	digest := strings.Repeat("b", 64)
	s.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body := `[
			{"tag_name":"v1.11.9","assets":[]},
			{"tag_name":"v1.15.0-alpha.1","prerelease":true,"assets":[]},
			{"tag_name":"v1.14.6","assets":[
				{"name":"sing-box-1.14.6-linux-amd64.tar.gz","digest":"sha256:` + digest + `","browser_download_url":"https://example.test/sing-box-1.14.6-linux-amd64.tar.gz"}
			]}
		]`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})}
	s.SetSingboxReleasesURLForTest("https://example.test/releases")

	versions, err := s.ListAvailableVersions(context.Background(), proto.CoreSingbox, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(versions) != 1 || versions[0] != "v1.14.6" {
		t.Fatalf("versions = %v, want [v1.14.6] (v1.11.9 and prerelease filtered)", versions)
	}

	assetName, err := SingboxAssetName("linux", "arm64", "v1.14.6")
	if err != nil || assetName != "sing-box-1.14.6-linux-arm64.tar.gz" {
		t.Fatalf("SingboxAssetName = %q, %v", assetName, err)
	}

	asset, err := s.resolveSingboxAsset(context.Background(), "v1.14.6", "sing-box-1.14.6-linux-amd64.tar.gz")
	if err != nil {
		t.Fatal(err)
	}
	if asset.Digest != "sha256:"+digest {
		t.Fatalf("unexpected digest: %q", asset.Digest)
	}
}

func TestSingboxCatalogsUseSeparateSources(t *testing.T) {
	s := NewCoreService(nil, nil)
	s.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != singboxReleasesAPI {
			t.Fatalf("unexpected default source: %s", r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`[{"tag_name":"v1.13.0"}]`)), Header: make(http.Header)}, nil
	})}
	s.officialSingbox.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "https://api.github.com/repos/SagerNet/sing-box/releases" {
			t.Fatalf("unexpected official source: %s", r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`[{"tag_name":"v1.14.0"}]`)), Header: make(http.Header)}, nil
	})}
	defaultVersions, err := s.ListAvailableVersions(context.Background(), proto.CoreSingbox, false)
	if err != nil {
		t.Fatal(err)
	}
	officialVersions, err := s.ListOfficialSingboxVersions(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if defaultVersions[0] != "v1.13.0" || officialVersions[0] != "v1.14.0" {
		t.Fatalf("unexpected catalogs: %v, %v", defaultVersions, officialVersions)
	}
}

func TestSingboxInboundValidation(t *testing.T) {
	validCases := []InboundInput{
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolHysteria2, Port: 443, StreamSettings: json.RawMessage(`{"network":"udp","security":"tls"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolTUIC, Port: 8443, Settings: json.RawMessage(`{"congestionControl":"bbr"}`), StreamSettings: json.RawMessage(`{"network":"udp","security":"tls"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolAnyTLS, Port: 9443, StreamSettings: json.RawMessage(`{"network":"tcp","security":"tls"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolVLESS, Port: 10443, StreamSettings: json.RawMessage(`{"network":"tcp","security":"reality"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolShadowsocks, Port: 8388, Settings: json.RawMessage(`{"method":"2022-blake3-aes-128-gcm"}`), StreamSettings: json.RawMessage(`{"network":"tcp","security":"shadowtls"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolTrojan, Port: 7443},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolVMess, Port: 6443},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolNaive, Port: 5443},
	}
	for _, tc := range validCases {
		if err := validateInboundInput(tc); err != nil {
			t.Fatalf("protocol %s should be valid on sing-box: %v", tc.Protocol, err)
		}
	}

	invalidCases := []InboundInput{
		{NodeID: 1, CoreType: proto.CoreXray, Protocol: proto.ProtocolHysteria2, Port: 443},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolMieru, Port: 443},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolHysteria2, Port: 443, StreamSettings: json.RawMessage(`{"security":"none"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolTUIC, Port: 443, Settings: json.RawMessage(`{"congestionControl":"invalid"}`)},
		{NodeID: 1, CoreType: proto.CoreSingbox, Protocol: proto.ProtocolVMess, Port: 443, StreamSettings: json.RawMessage(`{"security":"reality"}`)},
	}
	for _, tc := range invalidCases {
		if err := validateInboundInput(tc); err == nil {
			t.Fatalf("expected validation error for %+v", tc)
		}
	}
}

func TestSingboxCreateInboundSS2022AndPortConflict(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Node{}, &model.NodeCore{}, &model.Inbound{}, &model.ClientInbound{}); err != nil {
		t.Fatal(err)
	}
	node := model.Node{Name: "sb-node", Enabled: true}
	if err := db.Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.NodeCore{NodeID: node.ID, CoreType: proto.CoreSingbox, Installed: true}).Error; err != nil {
		t.Fatal(err)
	}
	svc := NewInboundService(db, nil)
	ib, err := svc.CreateInbound(context.Background(), InboundInput{
		NodeID:   node.ID,
		CoreType: proto.CoreSingbox,
		Protocol: proto.ProtocolShadowsocks,
		Port:     8388,
		Settings: json.RawMessage(`{"method":"2022-blake3-aes-128-gcm"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(ib.Settings, `"password"`) {
		t.Fatalf("expected auto-generated SS2022 key in %s", ib.Settings)
	}
}
