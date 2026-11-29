package mita

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestInstallRequiresSHA256BeforeDownload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("invalid digest reached download") }))
	defer srv.Close()
	for _, checksum := range []string{"", "abc", strings.Repeat("g", 64)} {
		if err := NewDriver(t.TempDir()).Install(context.Background(), proto.InstallCoreRequest{ArchiveURL: srv.URL, SHA256: checksum}); err == nil {
			t.Fatalf("accepted digest %q", checksum)
		}
	}
}
