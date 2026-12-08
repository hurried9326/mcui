package xray

import (
	"encoding/binary"
	"testing"
)

func TestPhase4GRPCStatsAndSafeRollback(t *testing.T) {
	// Build a minimal QueryStatsResponse protobuf payload:
	// Stat{name: "user>>>alice@example.com>>>traffic>>>uplink", value: 1234}
	name := "user>>>alice@example.com>>>traffic>>>uplink"
	var statMsg []byte
	statMsg = append(statMsg, 0x0a)
	statMsg = binary.AppendUvarint(statMsg, uint64(len(name)))
	statMsg = append(statMsg, []byte(name)...)
	statMsg = append(statMsg, 0x10)
	statMsg = binary.AppendUvarint(statMsg, 1234)

	var respPayload []byte
	respPayload = append(respPayload, 0x0a)
	respPayload = binary.AppendUvarint(respPayload, uint64(len(statMsg)))
	respPayload = append(respPayload, statMsg...)

	users, _, err := parseXrayQueryStatsProtobuf(respPayload)
	if err != nil {
		t.Fatalf("parseXrayQueryStatsProtobuf: %v", err)
	}
	if users["alice@example.com"].Up != 1234 {
		t.Fatalf("expected uplink 1234, got %+v", users)
	}

	// safeCredentialRollback must not panic on slice/map fields and must reject REALITY shortIds/privateKey changes.
	oldCfg := []byte(`{"inbounds":[{"tag":"v1","protocol":"vless","port":443,"listen":"0.0.0.0","settings":{"clients":[]},"streamSettings":{"realitySettings":{"privateKey":"k1","shortIds":["aa","bb"]}}}]}`)
	newCfg := []byte(`{"inbounds":[{"tag":"v1","protocol":"vless","port":443,"listen":"0.0.0.0","settings":{"clients":[]},"streamSettings":{"realitySettings":{"privateKey":"k2","shortIds":["aa"]}}}]}`)
	if safeCredentialRollback(oldCfg, newCfg) {
		t.Fatal("expected REALITY key/shortIds change to disallow rollback")
	}
}
