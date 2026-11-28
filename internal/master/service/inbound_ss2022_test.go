package service

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPrepareSS2022Settings(t *testing.T) {
	for _, tc := range []struct {
		method string
		size   int
	}{
		{"2022-blake3-aes-128-gcm", 16},
		{"2022-blake3-aes-256-gcm", 32},
		{"2022-blake3-chacha20-poly1305", 32},
	} {
		t.Run(tc.method, func(t *testing.T) {
			input := InboundInput{Protocol: proto.ProtocolShadowsocks, Settings: json.RawMessage(`{"method":"` + tc.method + `"}`)}
			if err := prepareSS2022Settings(&input, ""); err != nil {
				t.Fatal(err)
			}
			var settings map[string]string
			if err := json.Unmarshal(input.Settings, &settings); err != nil {
				t.Fatal(err)
			}
			original := settings["password"]
			decoded, err := base64.StdEncoding.DecodeString(original)
			if err != nil || len(decoded) != tc.size {
				t.Fatalf("generated key has invalid length: %d, %v", len(decoded), err)
			}
			previous := string(input.Settings)
			input.Settings = json.RawMessage(`{"method":"` + tc.method + `"}`)
			if err := prepareSS2022Settings(&input, previous); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(input.Settings, &settings); err != nil {
				t.Fatal(err)
			}
			if settings["password"] != original {
				t.Fatal("unchanged method must retain key")
			}
			custom := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("x", tc.size)))
			input.Settings, _ = json.Marshal(map[string]string{"method": tc.method, "password": custom})
			if err := prepareSS2022Settings(&input, previous); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(input.Settings, &settings); err != nil {
				t.Fatal(err)
			}
			if settings["password"] != custom {
				t.Fatal("custom key not saved")
			}
			input.Settings = json.RawMessage(`{"method":"` + tc.method + `","password":"invalid"}`)
			if err := prepareSS2022Settings(&input, previous); err == nil {
				t.Fatal("invalid key accepted")
			}
		})
	}
}
