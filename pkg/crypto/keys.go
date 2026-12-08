package crypto

import (
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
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
	if byteLen <= 0 {
		return "", errors.New("byteLen must be positive")
	}
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func RandomBase64(byteLen int) (string, error) {
	if byteLen <= 0 {
		return "", errors.New("byteLen must be positive")
	}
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

// Shadowsocks2022UserKey derives a method-sized PSK from a client credential using HKDF-SHA256.
func Shadowsocks2022UserKey(method, password string) string {
	return Shadowsocks2022UserKeyWithContext(method, password, "")
}

// Shadowsocks2022UserKeyWithContext derives a method-sized PSK bound to an optional inbound/user context using HKDF-SHA256.
func Shadowsocks2022UserKeyWithContext(method, password, context string) string {
	keyLen := 32
	if method == "2022-blake3-aes-128-gcm" {
		keyLen = 16
	}
	info := method
	if context != "" {
		info = method + ":" + context
	}
	derived, err := hkdf.Key(sha256.New, []byte(password), []byte("mcui:ss2022:user:v1"), []byte(info), keyLen)
	if err != nil {
		sum := sha256.Sum256([]byte("mcui:ss2022:user:" + info + ":" + password))
		return base64.StdEncoding.EncodeToString(sum[:keyLen])
	}
	return base64.StdEncoding.EncodeToString(derived)
}
