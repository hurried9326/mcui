package api

import (
	"encoding/json"
	"testing"
)

func TestPhase3ExtractOutboundEndpointAllowInsecure(t *testing.T) {
	var sbSecure map[string]any
	_ = json.Unmarshal([]byte(`{
		"type": "vless",
		"server": "example.com",
		"server_port": 443,
		"tls": {"enabled": true, "server_name": "example.com"}
	}`), &sbSecure)
	_, _, _, _, useTLS, sni, allowInsecure := extractOutboundEndpoint(sbSecure, "vless")
	if !useTLS || sni != "example.com" || allowInsecure {
		t.Fatalf("unexpected secure sing-box parse: useTLS=%v sni=%q allowInsecure=%v", useTLS, sni, allowInsecure)
	}

	var sbInsecure map[string]any
	_ = json.Unmarshal([]byte(`{
		"type": "vless",
		"server": "example.com",
		"server_port": 443,
		"tls": {"enabled": true, "insecure": true, "server_name": "example.com"}
	}`), &sbInsecure)
	_, _, _, _, _, _, allowInsecure = extractOutboundEndpoint(sbInsecure, "vless")
	if !allowInsecure {
		t.Fatal("expected allowInsecure=true for sing-box tls.insecure=true")
	}

	var xrayInsecure map[string]any
	_ = json.Unmarshal([]byte(`{
		"protocol": "vless",
		"settings": {"vnext": [{"address": "example.com", "port": 443}]},
		"streamSettings": {"security": "tls", "tlsSettings": {"serverName": "example.com", "allowInsecure": true}}
	}`), &xrayInsecure)
	_, _, _, _, useTLS, sni, allowInsecure = extractOutboundEndpoint(xrayInsecure, "vless")
	if !useTLS || sni != "example.com" || !allowInsecure {
		t.Fatalf("unexpected xray parse: useTLS=%v sni=%q allowInsecure=%v", useTLS, sni, allowInsecure)
	}
}
