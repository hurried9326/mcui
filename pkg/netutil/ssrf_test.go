package netutil

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPolicyCheckIP(t *testing.T) {
	strict := StrictPolicy()
	blocked := []string{
		"127.0.0.1",
		"::1",
		"::ffff:127.0.0.1",
		"10.0.0.1",
		"172.16.5.4",
		"192.168.1.1",
		"169.254.169.254",
		"fe80::1",
		"fd00:ec2::254",
		"100.64.0.1",
		"0.0.0.0",
		"224.0.0.1",
	}
	for _, s := range blocked {
		if err := strict.CheckIP(net.ParseIP(s)); err == nil {
			t.Fatalf("StrictPolicy expected %s to be blocked", s)
		}
	}
	allowed := []string{"1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"}
	for _, s := range allowed {
		if err := strict.CheckIP(net.ParseIP(s)); err != nil {
			t.Fatalf("StrictPolicy expected %s to be allowed, got %v", s, err)
		}
	}

	t.Setenv("MCUI_ALLOW_PRIVATE_INTEGRATIONS", "1")
	priv := IntegrationPolicy()
	if err := priv.CheckIP(net.ParseIP("192.168.1.10")); err != nil {
		t.Fatalf("IntegrationPolicy with private allow should allow RFC1918: %v", err)
	}
	if err := priv.CheckIP(net.ParseIP("127.0.0.1")); err != nil {
		t.Fatalf("IntegrationPolicy with private allow should allow loopback: %v", err)
	}
	if err := priv.CheckIP(net.ParseIP("169.254.169.254")); err == nil {
		t.Fatal("IntegrationPolicy should still block cloud metadata link-local IP")
	}
}

func TestSafeHTTPClientBlocksLoopbackAndRedirects(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	client := NewSafeHTTPClient(3*time.Second, StrictPolicy(), false)
	if _, err := client.Get(srv.URL); err == nil {
		t.Fatal("expected StrictPolicy HTTP client to block loopback test server")
	}

	t.Setenv("MCUI_ALLOW_PRIVATE_INTEGRATIONS", "1")
	privClient := NewSafeHTTPClient(3*time.Second, IntegrationPolicy(), false)
	redirSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, srv.URL, http.StatusFound)
	}))
	defer redirSrv.Close()

	if _, err := privClient.Get(redirSrv.URL); err == nil {
		t.Fatal("expected HTTP client to block automatic redirect")
	}
}
