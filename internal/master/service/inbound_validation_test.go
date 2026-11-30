package service

import (
	"encoding/json"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestValidateInboundInputRequiresXraySettingsObject(t *testing.T) {
	input := InboundInput{
		NodeID:   1,
		Protocol: proto.ProtocolVLESS,
		Port:     443,
		Settings: json.RawMessage(`[]`),
	}
	if err := validateInboundInput(input); err == nil {
		t.Fatal("array settings should be rejected")
	}
	input.Settings = json.RawMessage(`{"decryption":"none"}`)
	if err := validateInboundInput(input); err != nil {
		t.Fatalf("object settings rejected: %v", err)
	}
	input.Settings = nil
	if err := validateInboundInput(input); err != nil {
		t.Fatalf("omitted settings rejected: %v", err)
	}
}
