package server

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestPhase2OpenAPIRoutesMatchRegisteredAPIRoutes(t *testing.T) {
	spec := buildOpenAPISpec()
	paths, ok := spec["paths"].(map[string]any)
	if !ok {
		t.Fatal("missing paths map in OpenAPI spec")
	}

	if _, exists := paths["/api/clients/{id}/subscription"]; exists {
		t.Fatal("OpenAPI spec must not expose nonexistent /api/clients/{id}/subscription path")
	}
	if _, exists := paths["/api/clients/{id}/links"]; !exists {
		t.Fatal("OpenAPI spec must expose /api/clients/{id}/links")
	}

	raw, err := os.ReadFile("server.go")
	if err != nil {
		t.Fatalf("read server.go: %v", err)
	}
	re := regexp.MustCompile(`mux\.HandleFunc\("(GET|POST|PUT|PATCH|DELETE)\s+(/api/[^"]+)"`)
	matches := re.FindAllStringSubmatch(string(raw), -1)
	if len(matches) < 50 {
		t.Fatalf("expected at least 50 /api/ routes in server.go, found %d", len(matches))
	}

	for _, m := range matches {
		method := strings.ToLower(m[1])
		routePath := m[2]
		pathItem, ok := paths[routePath].(map[string]any)
		if !ok {
			t.Errorf("OpenAPI spec missing registered route %s %s", m[1], routePath)
			continue
		}
		if _, ok := pathItem[method]; !ok {
			t.Errorf("OpenAPI spec missing method %s for route %s", m[1], routePath)
		}
	}
}
