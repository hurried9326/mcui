package crypto

import "testing"

func TestPhase4CryptoValidationAndHKDF(t *testing.T) {
	if _, err := RandomHex(0); err == nil {
		t.Fatal("expected RandomHex(0) to return error")
	}
	if _, err := RandomHex(-1); err == nil {
		t.Fatal("expected RandomHex(-1) to return error")
	}
	if _, err := RandomBase64(0); err == nil {
		t.Fatal("expected RandomBase64(0) to return error")
	}
	if _, err := RandomBase64(-4); err == nil {
		t.Fatal("expected RandomBase64(-4) to return error")
	}

	k128 := Shadowsocks2022UserKey("2022-blake3-aes-128-gcm", "secret")
	if err := ValidateShadowsocks2022Key("2022-blake3-aes-128-gcm", k128); err != nil {
		t.Fatalf("derived 128-bit key invalid: %v", err)
	}
	k256 := Shadowsocks2022UserKey("2022-blake3-aes-256-gcm", "secret")
	if err := ValidateShadowsocks2022Key("2022-blake3-aes-256-gcm", k256); err != nil {
		t.Fatalf("derived 256-bit key invalid: %v", err)
	}
	kCtxA := Shadowsocks2022UserKeyWithContext("2022-blake3-aes-256-gcm", "secret", "ib-1:alice")
	kCtxB := Shadowsocks2022UserKeyWithContext("2022-blake3-aes-256-gcm", "secret", "ib-2:alice")
	if kCtxA == kCtxB || kCtxA == k256 {
		t.Fatal("expected HKDF context separation to produce distinct keys")
	}
}
