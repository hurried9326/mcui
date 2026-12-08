package tunnel_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hashicorp/yamux"
	mastertunnel "github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/wsconn"
)

func TestPhase4SupersededSessionDoesNotTriggerOnClosed(t *testing.T) {
	mgr := mastertunnel.NewManager()
	var connected atomic.Int32
	var closed atomic.Int32
	mgr.SetHooks(
		nil,
		func(uint) { connected.Add(1) },
		func(uint) { closed.Add(1) },
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = mgr.AcceptWebSocket(w, r, 42)
	}))
	defer srv.Close()

	dial := func() (*yamux.Session, *websocket.Conn) {
		ws, _, err := websocket.DefaultDialer.Dial("ws"+srv.URL[4:], nil)
		if err != nil {
			t.Fatal(err)
		}
		sess, err := yamux.Server(wsconn.New(ws), yamux.DefaultConfig())
		if err != nil {
			t.Fatal(err)
		}
		return sess, ws
	}

	s1, ws1 := dial()
	defer ws1.Close()
	defer s1.Close()

	deadline := time.Now().Add(2 * time.Second)
	for connected.Load() < 1 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}

	s2, ws2 := dial()
	defer ws2.Close()
	defer s2.Close()

	deadline = time.Now().Add(2 * time.Second)
	for connected.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(150 * time.Millisecond)

	if closed.Load() != 0 {
		t.Fatalf("expected superseded session close not to trigger onClosed, got %d", closed.Load())
	}
	if !mgr.IsOnline(42) {
		t.Fatal("expected node 42 to remain online on new session")
	}
	_ = context.Background()
}
