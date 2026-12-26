package api

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/pkg/proto"
)

func TestInboundPortProbeRPC(t *testing.T) {
	s := NewServer(nil, nil)
	defer s.Close()
	h := s.Handler()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	req := proto.InboundPortProbe{Listen: "127.0.0.1", Start: port, End: port, TCP: true}
	probe := func(want int) string {
		t.Helper()
		body, _ := json.Marshal(req)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/v1/probe/inbound-port", bytes.NewReader(body)))
		var env proto.APIEnvelope[proto.InboundPortProbeResult]
		if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil || w.Code != want || env.Success != (want == 200) {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return env.Obj.Conflict
	}
	if !strings.Contains(probe(200), ln.Addr().String()) {
		t.Fatal("missing bind error")
	}
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	if probe(200) != "" {
		t.Fatal("released port reported occupied")
	}
	req.Listen = "example.com"
	probe(400)
	req.Listen = "::1"
	req.End = 65536
	probe(400)
}
