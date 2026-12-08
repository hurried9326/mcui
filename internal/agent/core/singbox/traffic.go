package singbox

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hurried9326/mcui/pkg/proto"
)

var (
	userStatRe    = regexp.MustCompile(`^user>>>(.+)>>>traffic>>>(uplink|downlink)$`)
	inboundStatRe = regexp.MustCompile(`^inbound>>>(.+)>>>traffic>>>(uplink|downlink)$`)
)

func normalizeInboundStatTag(tag string) string {
	return strings.TrimSuffix(tag, "-ss")
}

func newH2CClient() *http.Client {
	p := new(http.Protocols)
	p.SetUnencryptedHTTP2(true)
	return &http.Client{
		Timeout: 4 * time.Second,
		Transport: &http.Transport{
			Protocols: p,
		},
	}
}

// queryV2RayAPIStats calls v2ray.core.app.stats.command.StatsService/QueryStats
// over cleartext HTTP/2 gRPC with reset=true.
func queryV2RayAPIStats(ctx context.Context, client *http.Client, port int) (map[string]proto.TrafficCounter, map[string]proto.TrafficCounter, error) {
	if port <= 0 {
		return nil, nil, nil
	}
	// QueryStatsRequest{reset: true} -> field 2, varint 1 -> 0x10 0x01
	reqFrame := []byte{0, 0, 0, 0, 2, 0x10, 0x01}
	endpoint := fmt.Sprintf("http://127.0.0.1:%d/v2ray.core.app.stats.command.StatsService/QueryStats", port)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(reqFrame))
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Content-Type", "application/grpc")
	req.Header.Set("TE", "trailers")

	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, nil, fmt.Errorf("v2ray_api HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return nil, nil, err
	}
	if status := resp.Trailer.Get("Grpc-Status"); status != "" && status != "0" {
		return nil, nil, fmt.Errorf("v2ray_api grpc status %s: %s", status, resp.Trailer.Get("Grpc-Message"))
	}
	if status := resp.Header.Get("Grpc-Status"); status != "" && status != "0" {
		return nil, nil, fmt.Errorf("v2ray_api grpc status %s: %s", status, resp.Header.Get("Grpc-Message"))
	}

	payload, err := unwrapGRPCFrame(body)
	if err != nil {
		return nil, nil, err
	}
	return parseQueryStatsResponse(payload)
}

func unwrapGRPCFrame(frame []byte) ([]byte, error) {
	if len(frame) == 0 {
		return nil, nil
	}
	if len(frame) < 5 {
		return nil, errors.New("truncated gRPC frame")
	}
	if frame[0] != 0 {
		return nil, fmt.Errorf("unsupported gRPC compression flag %d", frame[0])
	}
	n := binary.BigEndian.Uint32(frame[1:5])
	if int(n) > len(frame)-5 {
		return nil, errors.New("truncated gRPC payload")
	}
	return frame[5 : 5+n], nil
}

func parseQueryStatsResponse(payload []byte) (map[string]proto.TrafficCounter, map[string]proto.TrafficCounter, error) {
	users := make(map[string]proto.TrafficCounter)
	inbounds := make(map[string]proto.TrafficCounter)

	i := 0
	for i < len(payload) {
		tag, wireType, n := consumeTag(payload[i:])
		if n <= 0 {
			return nil, nil, errors.New("invalid QueryStatsResponse protobuf tag")
		}
		i += n
		if tag == 1 && wireType == 2 {
			msgBytes, m := consumeBytes(payload[i:])
			if m <= 0 {
				return nil, nil, errors.New("invalid Stat message bytes")
			}
			i += m
			name, val, err := parseStatMessage(msgBytes)
			if err != nil {
				return nil, nil, err
			}
			if val <= 0 || name == "" {
				continue
			}
			if match := userStatRe.FindStringSubmatch(name); len(match) == 3 {
				c := users[match[1]]
				if match[2] == "uplink" {
					c.Up += val
				} else {
					c.Down += val
				}
				users[match[1]] = c
				continue
			}
			if match := inboundStatRe.FindStringSubmatch(name); len(match) == 3 {
				ibTag := normalizeInboundStatTag(match[1])
				c := inbounds[ibTag]
				if match[2] == "uplink" {
					c.Up += val
				} else {
					c.Down += val
				}
				inbounds[ibTag] = c
			}
		} else {
			skip, err := skipField(payload[i:], wireType)
			if err != nil {
				return nil, nil, err
			}
			i += skip
		}
	}
	return users, inbounds, nil
}

func parseStatMessage(msg []byte) (string, int64, error) {
	var name string
	var val int64
	i := 0
	for i < len(msg) {
		tag, wireType, n := consumeTag(msg[i:])
		if n <= 0 {
			return "", 0, errors.New("invalid Stat protobuf tag")
		}
		i += n
		switch {
		case tag == 1 && wireType == 2:
			b, m := consumeBytes(msg[i:])
			if m <= 0 {
				return "", 0, errors.New("invalid Stat.name")
			}
			i += m
			name = string(b)
		case tag == 2 && wireType == 0:
			v, m := binary.Uvarint(msg[i:])
			if m <= 0 {
				return "", 0, errors.New("invalid Stat.value")
			}
			i += m
			val = int64(v)
		default:
			skip, err := skipField(msg[i:], wireType)
			if err != nil {
				return "", 0, err
			}
			i += skip
		}
	}
	return name, val, nil
}

func consumeTag(b []byte) (fieldNum int, wireType int, n int) {
	v, n := binary.Uvarint(b)
	if n <= 0 {
		return 0, 0, n
	}
	return int(v >> 3), int(v & 0x7), n
}

func consumeBytes(b []byte) ([]byte, int) {
	l, n := binary.Uvarint(b)
	if n <= 0 || l > uint64(len(b)-n) {
		return nil, -1
	}
	return b[n : n+int(l)], n + int(l)
}

func skipField(b []byte, wireType int) (int, error) {
	switch wireType {
	case 0:
		_, n := binary.Uvarint(b)
		if n <= 0 {
			return 0, errors.New("invalid varint")
		}
		return n, nil
	case 1:
		if len(b) < 8 {
			return 0, errors.New("truncated 64-bit field")
		}
		return 8, nil
	case 2:
		_, n := consumeBytes(b)
		if n <= 0 {
			return 0, errors.New("invalid length-delimited field")
		}
		return n, nil
	case 5:
		if len(b) < 4 {
			return 0, errors.New("truncated 32-bit field")
		}
		return 4, nil
	default:
		return 0, fmt.Errorf("unsupported protobuf wire type %d", wireType)
	}
}

type clashConnectionsSnapshot struct {
	Connections []clashConnection `json:"connections"`
}

type clashConnection struct {
	ID       string `json:"id"`
	Upload   int64  `json:"upload"`
	Download int64  `json:"download"`
	Metadata struct {
		Type        string `json:"type"`
		InboundUser string `json:"inboundUser"`
	} `json:"metadata"`
}

type clashConnState struct {
	tag  string
	user string
	up   int64
	down int64
}

type clashTrafficTracker struct {
	mu           sync.Mutex
	seen         map[string]clashConnState
	pending      map[string]proto.TrafficCounter
	pendingUsers map[string]proto.TrafficCounter
	client       *http.Client
}

func newClashTrafficTracker() *clashTrafficTracker {
	return &clashTrafficTracker{
		seen:         make(map[string]clashConnState),
		pending:      make(map[string]proto.TrafficCounter),
		pendingUsers: make(map[string]proto.TrafficCounter),
		client:       &http.Client{Timeout: 3 * time.Second},
	}
}

func (t *clashTrafficTracker) reset() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.seen = make(map[string]clashConnState)
	t.pending = make(map[string]proto.TrafficCounter)
	t.pendingUsers = make(map[string]proto.TrafficCounter)
}

func (t *clashTrafficTracker) runWS(port int, secret string, stopCh <-chan struct{}) {
	if port <= 0 {
		return
	}
	wsURL := fmt.Sprintf("ws://127.0.0.1:%d/connections", port)
	headers := http.Header{}
	if secret != "" {
		headers.Set("Authorization", "Bearer "+secret)
	}
	dialer := websocket.Dialer{HandshakeTimeout: 2 * time.Second}

	for {
		select {
		case <-stopCh:
			return
		default:
		}

		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		conn, _, err := dialer.DialContext(ctx, wsURL, headers)
		cancel()
		if err != nil {
			select {
			case <-stopCh:
				return
			case <-time.After(400 * time.Millisecond):
			}
			continue
		}

		conn.SetReadLimit(8 << 20)
		done := make(chan struct{})
		go func() {
			select {
			case <-stopCh:
				_ = conn.Close()
			case <-done:
			}
		}()

		for {
			_, msg, err := conn.ReadMessage()
			if err != nil {
				break
			}
			var snap clashConnectionsSnapshot
			if json.Unmarshal(msg, &snap) == nil {
				t.ingestSnapshot(snap)
			}
		}
		close(done)
		_ = conn.Close()

		select {
		case <-stopCh:
			return
		case <-time.After(300 * time.Millisecond):
		}
	}
}

func (t *clashTrafficTracker) pollOnce(ctx context.Context, port int, secret string) error {
	if port <= 0 {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/connections", port), nil)
	if err != nil {
		return err
	}
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	resp, err := t.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("clash_api /connections HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	var snap clashConnectionsSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return err
	}
	t.ingestSnapshot(snap)
	return nil
}

func extractClashInboundTag(metaType string) string {
	idx := strings.IndexByte(metaType, '/')
	if idx < 0 || idx+1 >= len(metaType) {
		return ""
	}
	return normalizeInboundStatTag(strings.TrimSpace(metaType[idx+1:]))
}

func (t *clashTrafficTracker) ingestSnapshot(snap clashConnectionsSnapshot) {
	t.mu.Lock()
	defer t.mu.Unlock()

	active := make(map[string]struct{}, len(snap.Connections))
	for _, c := range snap.Connections {
		if c.ID == "" {
			continue
		}
		active[c.ID] = struct{}{}
		tag := extractClashInboundTag(c.Metadata.Type)
		user := strings.TrimSpace(c.Metadata.InboundUser)
		if tag == "" && user == "" {
			continue
		}
		prev, exists := t.seen[c.ID]
		var upDelta, downDelta int64
		if !exists {
			upDelta = c.Upload
			downDelta = c.Download
		} else {
			if c.Upload >= prev.up {
				upDelta = c.Upload - prev.up
			} else {
				upDelta = c.Upload
			}
			if c.Download >= prev.down {
				downDelta = c.Download - prev.down
			} else {
				downDelta = c.Download
			}
		}
		if upDelta > 0 || downDelta > 0 {
			if tag != "" {
				cur := t.pending[tag]
				cur.Up += upDelta
				cur.Down += downDelta
				t.pending[tag] = cur
			}
			if user != "" {
				ucur := t.pendingUsers[user]
				ucur.Up += upDelta
				ucur.Down += downDelta
				t.pendingUsers[user] = ucur
			}
		}
		t.seen[c.ID] = clashConnState{tag: tag, user: user, up: c.Upload, down: c.Download}
	}
	for id := range t.seen {
		if _, ok := active[id]; !ok {
			delete(t.seen, id)
		}
	}
}

func (t *clashTrafficTracker) drain() map[string]proto.TrafficCounter {
	_, inboundsOut := t.drainWithUsers()
	return inboundsOut
}

func (t *clashTrafficTracker) drainWithUsers() (map[string]proto.TrafficCounter, map[string]proto.TrafficCounter) {
	t.mu.Lock()
	defer t.mu.Unlock()
	var usersOut, inboundsOut map[string]proto.TrafficCounter
	if len(t.pendingUsers) > 0 {
		usersOut = t.pendingUsers
		t.pendingUsers = make(map[string]proto.TrafficCounter)
	}
	if len(t.pending) > 0 {
		inboundsOut = t.pending
		t.pending = make(map[string]proto.TrafficCounter)
	}
	return usersOut, inboundsOut
}
