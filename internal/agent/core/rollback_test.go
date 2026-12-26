package core

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

func TestCanRestoreAfterAddition(t *testing.T) {
	old := []byte(`{"inbounds":[{"tag":"a","port":1},{"tag":"b","port":2}],"routing":{"policy":"block"}}`)
	sum := sha256.Sum256(old)
	hash := hex.EncodeToString(sum[:16])
	addition := `{"inbounds":[{"tag":"a","port":1},{"tag":"c","port":3},{"tag":"b","port":2}],"routing":{"policy":"block"}}`
	if !CanRestoreAfterAddition(old, []byte(addition), hash) {
		t.Fatal("pure addition rejected")
	}
	if CanRestoreAfterAddition(old, []byte(addition), "stale") {
		t.Fatal("unverified LKG accepted")
	}
	for _, candidate := range []string{string(old), strings.Replace(addition, "block", "allow", 1), strings.Replace(addition, `"port":2`, `"port":4`, 1), strings.Replace(addition, `"a"`, `"deleted"`, 1)} {
		if CanRestoreAfterAddition(old, []byte(candidate), hash) {
			t.Fatalf("unsafe rollback for %s", candidate)
		}
	}
}
