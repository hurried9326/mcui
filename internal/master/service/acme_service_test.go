package service

import (
	"reflect"
	"testing"
)

func TestNormalizeCertificateDomains(t *testing.T) {
	domains, err := normalizeCertificateDomains([]string{" node.example.com ", "*.example.com", "NODE.example.com"})
	if err != nil {
		t.Fatalf("normalize domains: %v", err)
	}
	want := []string{"node.example.com", "*.example.com"}
	if !reflect.DeepEqual(domains, want) {
		t.Fatalf("domains = %#v, want %#v", domains, want)
	}
	for _, invalid := range [][]string{{"127.0.0.1"}, {"localhost"}, {"bad_domain.example.com"}, {"*.com"}} {
		if _, err := normalizeCertificateDomains(invalid); err == nil {
			t.Errorf("normalizeCertificateDomains(%q) unexpectedly succeeded", invalid)
		}
	}
}
