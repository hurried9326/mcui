package crypto

import (
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
)

type RealityKeyPair struct {
	PrivateKey string `json:"privateKey"`
	PublicKey  string `json:"publicKey"`
}

// GenerateRealityKeyPair creates an X25519 key pair in raw URL-safe base64 format,
// matching `xray x25519` output.
func GenerateRealityKeyPair() (RealityKeyPair, error) {
	curve := ecdh.X25519()
	priv, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		return RealityKeyPair{}, err
	}
	return RealityKeyPair{
		PrivateKey: base64.RawURLEncoding.EncodeToString(priv.Bytes()),
		PublicKey:  base64.RawURLEncoding.EncodeToString(priv.PublicKey().Bytes()),
	}, nil
}

func RandomHex(byteLen int) (string, error) {
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func RandomBase64(byteLen int) (string, error) {
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(buf), nil
}

func Shadowsocks2022KeySize(method string) (int, error) {
	switch method {
	case "2022-blake3-aes-128-gcm":
		return 16, nil
	case "2022-blake3-aes-256-gcm", "2022-blake3-chacha20-poly1305":
		return 32, nil
	default:
		return 0, fmt.Errorf("unsupported Shadowsocks 2022 method %q", method)
	}
}

func ValidateShadowsocks2022Key(method, key string) error {
	n, err := Shadowsocks2022KeySize(method)
	if err != nil {
		return err
	}
	decoded, err := base64.StdEncoding.Strict().DecodeString(key)
	if err != nil || len(decoded) != n || base64.StdEncoding.EncodeToString(decoded) != key {
		return fmt.Errorf("%s requires a standard Base64 key encoding %d bytes", method, n)
	}
	return nil
}

func SHA256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// Shadowsocks2022UserKey converts a client credential into a method-sized PSK.
func Shadowsocks2022UserKey(method, password string) string {
	sum := sha256.Sum256([]byte("mcui:ss2022:user:" + password))
	if method == "2022-blake3-aes-128-gcm" {
		return base64.StdEncoding.EncodeToString(sum[:16])
	}
	return base64.StdEncoding.EncodeToString(sum[:])
}
