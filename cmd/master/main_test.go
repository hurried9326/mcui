package main

import "testing"

func TestValidateTLSOptionsRequiresCertificateAndKeyTogether(t *testing.T) {
	tests := []struct {
		name    string
		cert    string
		key     string
		wantTLS bool
		wantErr bool
	}{
		{name: "HTTP", wantTLS: false},
		{name: "TLS", cert: "cert.pem", key: "key.pem", wantTLS: true},
		{name: "missing key", cert: "cert.pem", wantErr: true},
		{name: "missing certificate", key: "key.pem", wantErr: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gotTLS, err := validateTLSOptions(test.cert, test.key)
			if (err != nil) != test.wantErr {
				t.Fatalf("error = %v, wantErr %v", err, test.wantErr)
			}
			if err == nil && gotTLS != test.wantTLS {
				t.Fatalf("TLS enabled = %v, want %v", gotTLS, test.wantTLS)
			}
		})
	}
}
