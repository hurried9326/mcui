package netutil

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidatePathInDirs(t *testing.T) {
	root := t.TempDir()
	allowed := filepath.Join(root, "certs")
	outside := filepath.Join(root, "outside")
	if err := os.MkdirAll(allowed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0o700); err != nil {
		t.Fatal(err)
	}
	validFile := filepath.Join(allowed, "node.pem")
	if err := os.WriteFile(validFile, []byte("cert"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := ValidatePathInDirs(validFile, []string{allowed}); err != nil {
		t.Fatalf("expected valid path to pass: %v", err)
	}
	if _, err := ValidatePathInDirs(filepath.Join(allowed, "..", "outside", "secret.key"), []string{allowed}); err == nil {
		t.Fatal("expected traversal path to fail")
	}
	if _, err := ValidatePathInDirs("relative/cert.pem", []string{allowed}); err == nil {
		t.Fatal("expected relative path to fail")
	}
}

func TestValidateExternalURL(t *testing.T) {
	if _, err := ValidateExternalURL("https://example.org/rules.srs", true); err != nil {
		t.Fatalf("expected valid https URL to pass: %v", err)
	}
	for _, bad := range []string{
		"file:///etc/passwd",
		"http://example.org/rules.srs",
		"https://127.0.0.1/rules.srs",
		"https://169.254.169.254/latest",
		"https://localhost/test",
		"https://metadata.internal/x",
	} {
		if _, err := ValidateExternalURL(bad, true); err == nil {
			t.Fatalf("expected %q to be rejected", bad)
		}
	}
}
