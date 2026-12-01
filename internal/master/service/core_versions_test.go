package service

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestCoreVersionsLargeResponseAndStaleCache(t *testing.T) {
	for _, coreType := range []proto.CoreType{proto.CoreXray, proto.CoreSingbox, proto.CoreMita} {
		t.Run(string(coreType), func(t *testing.T) {
			s := NewCoreService(nil, nil)
			fail := false
			calls := 0
			s.httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				if fail {
					return &http.Response{StatusCode: http.StatusBadGateway, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}, nil
				}
				body := `[{"tag_name":"v1.14.6"}]` + strings.Repeat(" ", 4<<20)
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
			})}

			versions, err := s.ListAvailableVersions(context.Background(), coreType, false)
			if err != nil || len(versions) != 1 || versions[0] != "v1.14.6" {
				t.Fatalf("large response: versions=%v, err=%v", versions, err)
			}
			// Expire the successful cache and make the next upstream request fail.
			switch coreType {
			case proto.CoreXray:
				s.cachedAt = time.Time{}
			case proto.CoreSingbox:
				s.singboxCachedAt = time.Time{}
			case proto.CoreMita:
				s.mitaCachedAt = time.Time{}
			}
			fail = true
			versions, err = s.ListAvailableVersions(context.Background(), coreType, false)
			if err != nil || len(versions) != 1 || versions[0] != "v1.14.6" || calls != 2 {
				t.Fatalf("stale fallback: versions=%v, calls=%d, err=%v", versions, calls, err)
			}
			versions[0] = "changed"
			if _, err := s.ListAvailableVersions(context.Background(), coreType, true); err == nil {
				t.Fatal("forced refresh should report upstream failure")
			}
			versions, err = s.ListAvailableVersions(context.Background(), coreType, false)
			if err != nil || len(versions) != 1 || versions[0] != "v1.14.6" {
				t.Fatalf("cached versions must not be mutated by callers: %v, %v", versions, err)
			}
		})
	}
}

func TestCoreVersionsResponseLimit(t *testing.T) {
	s := NewCoreService(nil, nil)
	s.httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(io.LimitReader(zeroReader{}, maxCoreReleasesBytes+1)), Header: make(http.Header)}, nil
	})}
	_, err := s.ListAvailableVersions(context.Background(), proto.CoreSingbox, false)
	if err == nil || !strings.Contains(err.Error(), "response exceeds") {
		t.Fatalf("expected explicit response size error, got %v", err)
	}
}

type zeroReader struct{}

func (zeroReader) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}
