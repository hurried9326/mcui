package service

import "testing"

func TestIsAllowedSingboxArchiveURL(t *testing.T) {
	cases := []struct {
		name         string
		archiveURL   string
		testOverride string
		want         bool
	}{
		{name: "GitHub release", archiveURL: "https://github.com/SagerNet/sing-box/releases/download/v1.14.6/sing-box.tar.gz", want: true},
		{name: "explicit local test server", archiveURL: "http://127.0.0.1:8080/archive", testOverride: "http://127.0.0.1:8080/archive", want: true},
		{name: "override must match exactly", archiveURL: "http://127.0.0.1:8080/other", testOverride: "http://127.0.0.1:8080/archive", want: false},
		{name: "reject non GitHub HTTPS", archiveURL: "https://evil.example/archive", want: false},
		{name: "reject GitHub user info", archiveURL: "https://user@github.com/archive", want: false},
		{name: "reject HTTP GitHub", archiveURL: "http://github.com/archive", want: false},
		{name: "reject malformed URL", archiveURL: "://github.com/archive", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isAllowedSingboxArchiveURL(tc.archiveURL, tc.testOverride); got != tc.want {
				t.Fatalf("isAllowedSingboxArchiveURL(%q, %q) = %v, want %v", tc.archiveURL, tc.testOverride, got, tc.want)
			}
		})
	}
}
