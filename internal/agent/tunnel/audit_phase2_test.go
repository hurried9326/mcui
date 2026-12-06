package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/agent/config"
	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

type stubTrafficDriver struct {
	coreType proto.CoreType
	batches  []map[string]proto.TrafficCounter
	idx      int
}

func (s *stubTrafficDriver) Type() proto.CoreType { return s.coreType }
func (s *stubTrafficDriver) Status() proto.CoreStatus {
	return proto.CoreStatus{CoreType: s.coreType, Installed: true, State: proto.CoreRunning}
}
func (s *stubTrafficDriver) Install(context.Context, proto.InstallCoreRequest) error { return nil }
func (s *stubTrafficDriver) Uninstall(context.Context) error                         { return nil }
func (s *stubTrafficDriver) Start(context.Context) error                             { return nil }
func (s *stubTrafficDriver) Stop(context.Context) error                              { return nil }
func (s *stubTrafficDriver) Restart(context.Context) error                           { return nil }
func (s *stubTrafficDriver) ApplyState(context.Context, proto.DesiredCoreSpec) (proto.ApplyStateResponse, error) {
	return proto.ApplyStateResponse{Applied: true}, nil
}
func (s *stubTrafficDriver) CollectTraffic(context.Context) (map[string]proto.TrafficCounter, map[string]proto.TrafficCounter, error) {
	if s.idx >= len(s.batches) {
		return nil, nil, nil
	}
	u := s.batches[s.idx]
	s.idx++
	return u, map[string]proto.TrafficCounter{"ib-1": {Up: u["alice"].Up, Down: u["alice"].Down}}, nil
}
func (s *stubTrafficDriver) RestoreLKG(context.Context) error { return nil }
func (s *stubTrafficDriver) RecentLogs(int) []string          { return nil }

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPhase2SendReportBuffersTrafficAcrossFailures(t *testing.T) {
	drv := &stubTrafficDriver{
		coreType: proto.CoreXray,
		batches: []map[string]proto.TrafficCounter{
			{"alice": {Up: 100, Down: 200}},
			{"alice": {Up: 50, Down: 75}},
			{"alice": {Up: 25, Down: 25}},
		},
	}
	cores := core.NewManager(drv)
	client := NewClient("", &config.Config{DataDir: t.TempDir()}, cores)

	attempt := 0
	var delivered []proto.AgentReport
	httpClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			attempt++
			raw, _ := io.ReadAll(r.Body)
			var rep proto.AgentReport
			if err := json.Unmarshal(raw, &rep); err != nil {
				t.Fatalf("decode report: %v", err)
			}
			switch attempt {
			case 1:
				return nil, errors.New("tunnel reset")
			case 2:
				return &http.Response{
					StatusCode: http.StatusBadGateway,
					Body:       io.NopCloser(strings.NewReader("bad gateway")),
				}, nil
			default:
				delivered = append(delivered, rep)
				return &http.Response{
					StatusCode: http.StatusNoContent,
					Body:       io.NopCloser(strings.NewReader("")),
				}, nil
			}
		}),
	}

	// Attempt 1 (network error): delta 100/200 must stay buffered.
	client.sendReport(context.Background(), httpClient)
	// Attempt 2 (HTTP 502): delta 50/75 accumulates to 150/275.
	client.sendReport(context.Background(), httpClient)
	// Attempt 3 (HTTP 204): delta 25/25 accumulates to 175/300 and is delivered.
	client.sendReport(context.Background(), httpClient)
	// Attempt 4 (HTTP 204, no new traffic): previously delivered traffic must NOT repeat.
	client.sendReport(context.Background(), httpClient)

	if len(delivered) != 2 {
		t.Fatalf("expected 2 delivered reports, got %d", len(delivered))
	}
	gotUser := delivered[0].UserTraffic["alice"]
	if gotUser.Up != 175 || gotUser.Down != 300 {
		t.Fatalf("delivered user traffic = %+v, want {Up:175 Down:300}", gotUser)
	}
	gotIb := delivered[0].InboundTraffic["ib-1"]
	if gotIb.Up != 175 || gotIb.Down != 300 {
		t.Fatalf("delivered inbound traffic = %+v, want {Up:175 Down:300}", gotIb)
	}
	if len(delivered[1].UserTraffic) != 0 || len(delivered[1].InboundTraffic) != 0 {
		t.Fatalf("expected cleared buffer on 4th report, got users=%+v inbounds=%+v", delivered[1].UserTraffic, delivered[1].InboundTraffic)
	}
}
