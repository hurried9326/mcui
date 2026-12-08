package service

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	totpPeriod       = 30
	totpDigits       = 6
	totpRecoveryCnt  = 8
	totpRecoveryAlph = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
)

func GenerateTOTPSecret() (string, error) {
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(buf), nil
}

func BuildTOTPURI(issuer, account, secret string) string {
	label := url.PathEscape(issuer + ":" + account)
	q := url.Values{}
	q.Set("secret", secret)
	q.Set("issuer", issuer)
	q.Set("algorithm", "SHA1")
	q.Set("digits", "6")
	q.Set("period", "30")
	return fmt.Sprintf("otpauth://totp/%s?%s", label, q.Encode())
}

func VerifyTOTPCode(secret, code string, now time.Time) bool {
	_, ok := VerifyTOTPCodeStep(secret, code, now)
	return ok
}

// VerifyTOTPCodeStep validates a 6-digit TOTP code within the +/-1 step window
// and returns the matched counter step so callers can prevent replay within the window.
func VerifyTOTPCodeStep(secret, code string, now time.Time) (int64, bool) {
	normalizedCode := strings.TrimSpace(code)
	if len(normalizedCode) != totpDigits {
		return 0, false
	}
	normSecret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(normSecret)
	if err != nil || len(key) == 0 {
		return 0, false
	}
	counter := now.UTC().Unix() / totpPeriod
	for delta := int64(-1); delta <= 1; delta++ {
		step := counter + delta
		if step < 0 {
			continue
		}
		expected := computeTOTP(key, uint64(step))
		if subtle.ConstantTimeCompare([]byte(normalizedCode), []byte(expected)) == 1 {
			return step, true
		}
	}
	return 0, false
}

func computeTOTP(key []byte, counter uint64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], counter)
	mac := hmac.New(sha1.New, key)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	code := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])
	return fmt.Sprintf("%06d", code%1000000)
}

func GenerateTOTPRecoveryCodes() (plain []string, hashesJSON string, err error) {
	plain = make([]string, 0, totpRecoveryCnt)
	hashes := make([]string, 0, totpRecoveryCnt)
	buf := make([]byte, 12)
	for i := 0; i < totpRecoveryCnt; i++ {
		if _, err := rand.Read(buf); err != nil {
			return nil, "", err
		}
		chars := make([]byte, 12)
		for j, b := range buf {
			chars[j] = totpRecoveryAlph[int(b)%len(totpRecoveryAlph)]
		}
		code := fmt.Sprintf("%s-%s-%s", string(chars[0:4]), string(chars[4:8]), string(chars[8:12]))
		plain = append(plain, code)
		hashes = append(hashes, hashRecoveryCode(code))
	}
	raw, err := json.Marshal(hashes)
	if err != nil {
		return nil, "", err
	}
	return plain, string(raw), nil
}

func normalizeRecoveryCode(code string) string {
	replacer := strings.NewReplacer("-", "", " ", "", "\t", "")
	return strings.ToUpper(replacer.Replace(strings.TrimSpace(code)))
}

func hashRecoveryCode(code string) string {
	norm := normalizeRecoveryCode(code)
	sum := sha256.Sum256([]byte("mcui-recovery-v1:" + norm))
	return hex.EncodeToString(sum[:])
}

func consumeRecoveryCodeHash(hashesJSON, code string) (nextJSON string, matched bool) {
	norm := normalizeRecoveryCode(code)
	if len(norm) < 8 || strings.TrimSpace(hashesJSON) == "" {
		return hashesJSON, false
	}
	var hashes []string
	if err := json.Unmarshal([]byte(hashesJSON), &hashes); err != nil || len(hashes) == 0 {
		return hashesJSON, false
	}
	target := hashRecoveryCode(norm)
	idx := -1
	for i, h := range hashes {
		if len(h) == len(target) && subtle.ConstantTimeCompare([]byte(h), []byte(target)) == 1 {
			idx = i
		}
	}
	if idx < 0 {
		return hashesJSON, false
	}
	remaining := make([]string, 0, len(hashes)-1)
	remaining = append(remaining, hashes[:idx]...)
	remaining = append(remaining, hashes[idx+1:]...)
	raw, err := json.Marshal(remaining)
	if err != nil {
		return hashesJSON, false
	}
	return string(raw), true
}
