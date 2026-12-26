package core

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
)

// RestoreAfterFailedStart authorizes only the verified LKG digest. Keep the
// original error even on recovery: the requested configuration isn't running.
func RestoreAfterFailedStart(cause error, blockPath string, old []byte, restore func([]byte) error) error {
	sum := sha256.Sum256(old)
	err := os.WriteFile(blockPath, []byte(hex.EncodeToString(sum[:])), 0o600)
	if err == nil {
		err = restore(old)
	}
	if err != nil {
		return errors.Join(cause, fmt.Errorf("restore previous configuration: %w", err))
	}
	return fmt.Errorf("%w; restored previous configuration", cause)
}

// CanRestoreAfterAddition is intentionally stricter than the credential check.
// Restart only the exact running LKG, and only when the candidate adds listeners
// without changing existing inbounds, routing or other policy. Callers must also
// apply their core-specific credential checks before authorizing the LKG.
func CanRestoreAfterAddition(old, candidate []byte, runningHash string) bool {
	sum := sha256.Sum256(old)
	if len(old) == 0 || runningHash != hex.EncodeToString(sum[:16]) {
		return false
	}
	decode := func(raw []byte) (map[string]any, []any) {
		var config map[string]any
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		if dec.Decode(&config) != nil {
			return nil, nil
		}
		inbounds, _ := config["inbounds"].([]any)
		delete(config, "inbounds")
		// sing-box derives these accounting lists from the inbounds.
		experimental, _ := config["experimental"].(map[string]any)
		api, _ := experimental["v2ray_api"].(map[string]any)
		stats, _ := api["stats"].(map[string]any)
		delete(stats, "inbounds")
		delete(stats, "users")
		return config, inbounds
	}
	before, existing := decode(old)
	after, desired := decode(candidate)
	if len(existing) == 0 || len(desired) <= len(existing) || !reflect.DeepEqual(before, after) {
		return false
	}
	// Enabling a previously disabled inbound can insert it between two others.
	for _, next := range desired {
		if reflect.DeepEqual(existing[0], next) {
			existing = existing[1:]
			if len(existing) == 0 {
				return true
			}
		}
	}
	return false
}
