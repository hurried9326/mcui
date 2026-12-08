package hub

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	maxWSClients    = 128
	wsSendQueueSize = 64
	wsReadLimit     = 4096
	wsPongWait      = 60 * time.Second
	wsPingPeriod    = 25 * time.Second
	wsWriteWait     = 5 * time.Second
)

type Event struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

type wsClient struct {
	conn *websocket.Conn
	send chan []byte
}

type Hub struct {
	mu      sync.Mutex
	clients map[*wsClient]struct{}
}

func New() *Hub {
	return &Hub{clients: make(map[*wsClient]struct{})}
}

// The default origin check accepts only requests whose Origin host matches Host.
var upgrader = websocket.Upgrader{}

func (h *Hub) removeClient(c *wsClient) {
	h.mu.Lock()
	_, exists := h.clients[c]
	if exists {
		delete(h.clients, c)
		close(c.send)
	}
	h.mu.Unlock()
	if exists {
		_ = c.conn.Close()
	}
}

func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	atCapacity := len(h.clients) >= maxWSClients
	h.mu.Unlock()
	if atCapacity {
		http.Error(w, "too many active websocket connections", http.StatusServiceUnavailable)
		return
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	client := &wsClient{
		conn: conn,
		send: make(chan []byte, wsSendQueueSize),
	}

	h.mu.Lock()
	if len(h.clients) >= maxWSClients {
		h.mu.Unlock()
		_ = conn.Close()
		return
	}
	h.clients[client] = struct{}{}
	h.mu.Unlock()

	conn.SetReadLimit(wsReadLimit)
	_ = conn.SetReadDeadline(time.Now().Add(wsPongWait))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(wsPongWait))
	})

	// Dedicated writer goroutine serializes socket writes and sends keepalive pings.
	go func() {
		ticker := time.NewTicker(wsPingPeriod)
		defer func() {
			ticker.Stop()
			h.removeClient(client)
		}()
		for {
			select {
			case msg, ok := <-client.send:
				_ = conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
				if !ok {
					_ = conn.WriteMessage(websocket.CloseMessage, nil)
					return
				}
				if err := conn.WriteMessage(websocket.TextMessage, msg); err != nil {
					return
				}
			case <-ticker.C:
				_ = conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
				if err := conn.WriteMessage(websocket.PingMessage, nil); err != nil {
					return
				}
			}
		}
	}()

	go func() {
		defer h.removeClient(client)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
}

func (h *Hub) Broadcast(eventType string, data any) {
	raw, err := json.Marshal(Event{Type: eventType, Data: data})
	if err != nil {
		return
	}
	h.mu.Lock()
	var slow []*wsClient
	for client := range h.clients {
		select {
		case client.send <- raw:
		default:
			slow = append(slow, client)
		}
	}
	for _, client := range slow {
		delete(h.clients, client)
		close(client.send)
	}
	h.mu.Unlock()
	for _, client := range slow {
		_ = client.conn.Close()
	}
}
