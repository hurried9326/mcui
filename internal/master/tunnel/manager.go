package tunnel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hashicorp/yamux"
	"github.com/hurried9326/mcui/pkg/proto"
	"github.com/hurried9326/mcui/pkg/wsconn"
)

var ErrNodeOffline = errors.New("agent node is offline")

type ReportHandler func(nodeID uint, report proto.AgentReport)

type ConnectHandler func(nodeID uint)

type BinaryHandler func(rw http.ResponseWriter, req *http.Request, nodeID uint)

type nodeSession struct {
	nodeID  uint
	session *yamux.Session
	client  *http.Client
}

type Manager struct {
	mu          sync.RWMutex
	sessions    map[uint]*nodeSession
	onReport    ReportHandler
	onConnected ConnectHandler
	onClosed    ConnectHandler
	onBinary    BinaryHandler
}

func NewManager() *Manager {
	return &Manager{
		sessions: make(map[uint]*nodeSession),
	}
}

func (m *Manager) SetHooks(onReport ReportHandler, onConnected, onClosed ConnectHandler) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onReport = onReport
	m.onConnected = onConnected
	m.onClosed = onClosed
}

func (m *Manager) SetBinaryHandler(fn BinaryHandler) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onBinary = fn
}

func (m *Manager) IsOnline(nodeID uint) bool {
	m.mu.RLock()
	ns, ok := m.sessions[nodeID]
	m.mu.RUnlock()
	return ok && !ns.session.IsClosed()
}

func (m *Manager) Disconnect(nodeID uint) {
	m.mu.Lock()
	ns, ok := m.sessions[nodeID]
	if ok {
		delete(m.sessions, nodeID)
	}
	m.mu.Unlock()
	if ok {
		_ = ns.session.Close()
	}
}

func (m *Manager) DisconnectAll() {
	m.mu.Lock()
	sessions := make([]*nodeSession, 0, len(m.sessions))
	for id, ns := range m.sessions {
		sessions = append(sessions, ns)
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	for _, ns := range sessions {
		_ = ns.session.Close()
	}
}

var wsUpgrader = websocket.Upgrader{
	CheckOrigin: func(*http.Request) bool { return true },
}

func (m *Manager) AcceptWebSocket(w http.ResponseWriter, r *http.Request, nodeID uint) error {
	ws, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return err
	}

	ymCfg := yamux.DefaultConfig()
	ymCfg.EnableKeepAlive = true
	ymCfg.KeepAliveInterval = 15 * time.Second
	ymCfg.LogOutput = io.Discard

	session, err := yamux.Client(wsconn.New(ws), ymCfg)
	if err != nil {
		_ = ws.Close()
		return err
	}

	httpClient := &http.Client{
		Timeout: 25 * time.Second,
		Transport: &http.Transport{
			DialContext: func(_ context.Context, _, _ string) (net.Conn, error) {
				return session.Open()
			},
		},
	}

	ns := &nodeSession{
		nodeID:  nodeID,
		session: session,
		client:  httpClient,
	}

	m.mu.Lock()
	prev := m.sessions[nodeID]
	m.sessions[nodeID] = ns
	onConnected := m.onConnected
	onClosed := m.onClosed
	m.mu.Unlock()

	if prev != nil {
		_ = prev.session.Close()
	}
	if onConnected != nil {
		go onConnected(nodeID)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("POST /internal/v1/report", func(rw http.ResponseWriter, req *http.Request) {
		var rep proto.AgentReport
		if err := json.NewDecoder(io.LimitReader(req.Body, 4<<20)).Decode(&rep); err != nil {
			rw.WriteHeader(http.StatusBadRequest)
			return
		}
		m.mu.RLock()
		fn := m.onReport
		m.mu.RUnlock()
		if fn != nil {
			fn(nodeID, rep)
		}
		rw.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /internal/v1/agent-binary", func(rw http.ResponseWriter, req *http.Request) {
		m.mu.RLock()
		fn := m.onBinary
		m.mu.RUnlock()
		if fn == nil {
			http.NotFound(rw, req)
			return
		}
		fn(rw, req, nodeID)
	})

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		_ = srv.Serve(session)
		wasCurrent := false
		m.mu.Lock()
		if cur, ok := m.sessions[nodeID]; ok && cur == ns {
			delete(m.sessions, nodeID)
			wasCurrent = true
		}
		m.mu.Unlock()
		_ = session.Close()
		if wasCurrent && onClosed != nil {
			onClosed(nodeID)
		}
	}()

	return nil
}

func (m *Manager) doJSON(ctx context.Context, nodeID uint, method, path string, reqBody any, respObj any) error {
	m.mu.RLock()
	ns, ok := m.sessions[nodeID]
	m.mu.RUnlock()
	if !ok || ns.session.IsClosed() {
		return ErrNodeOffline
	}

	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, "http://agent"+path, bodyReader)
	if err != nil {
		return err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := ns.client.Do(req)
	if err != nil {
		return fmt.Errorf("agent rpc %s: %w", path, err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return err
	}

	var env struct {
		Success bool            `json:"success"`
		Msg     string          `json:"msg"`
		Obj     json.RawMessage `json:"obj"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("agent invalid response (HTTP %d): %w", resp.StatusCode, err)
	}
	if !env.Success {
		if env.Msg != "" {
			return errors.New(env.Msg)
		}
		return fmt.Errorf("agent HTTP %d", resp.StatusCode)
	}
	if respObj != nil && len(env.Obj) > 0 {
		return json.Unmarshal(env.Obj, respObj)
	}
	return nil
}

func (m *Manager) InstallCore(ctx context.Context, nodeID uint, req proto.InstallCoreRequest) (proto.CoreStatus, error) {
	var out proto.CoreStatus
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/cores/install", req, &out)
	return out, err
}

func (m *Manager) InstallCoreArchive(ctx context.Context, nodeID uint, version, checksum, archivePath string) (proto.CoreStatus, error) {
	m.mu.RLock()
	ns, ok := m.sessions[nodeID]
	m.mu.RUnlock()
	if !ok || ns.session.IsClosed() {
		return proto.CoreStatus{}, ErrNodeOffline
	}
	archive, err := os.Open(archivePath)
	if err != nil {
		return proto.CoreStatus{}, err
	}
	defer archive.Close()
	stat, err := archive.Stat()
	if err != nil {
		return proto.CoreStatus{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://agent/v1/cores/install-archive", archive)
	if err != nil {
		return proto.CoreStatus{}, err
	}
	req.ContentLength = stat.Size()
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-MCUI-Core-Type", string(proto.CoreSingbox))
	req.Header.Set("X-MCUI-Core-Version", version)
	req.Header.Set("X-MCUI-Core-SHA256", checksum)
	resp, err := (&http.Client{Transport: ns.client.Transport}).Do(req)
	if err != nil {
		return proto.CoreStatus{}, fmt.Errorf("agent archive rpc: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return proto.CoreStatus{}, err
	}
	var env struct {
		Success bool            `json:"success"`
		Msg     string          `json:"msg"`
		Obj     json.RawMessage `json:"obj"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return proto.CoreStatus{}, fmt.Errorf("agent invalid archive response (HTTP %d): %w", resp.StatusCode, err)
	}
	if !env.Success {
		if env.Msg != "" {
			return proto.CoreStatus{}, errors.New(env.Msg)
		}
		return proto.CoreStatus{}, fmt.Errorf("agent archive HTTP %d", resp.StatusCode)
	}
	var out proto.CoreStatus
	if err := json.Unmarshal(env.Obj, &out); err != nil {
		return proto.CoreStatus{}, err
	}
	return out, nil
}

func (m *Manager) UninstallCore(ctx context.Context, nodeID uint, coreType proto.CoreType) (proto.CoreStatus, error) {
	var out proto.CoreStatus
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/cores/uninstall", proto.UninstallCoreRequest{CoreType: coreType}, &out)
	return out, err
}

func (m *Manager) TriggerAgentUpdate(ctx context.Context, nodeID uint, req proto.AgentUpdateRequest) error {
	return m.doJSON(ctx, nodeID, http.MethodPost, "/v1/agent/update", req, nil)
}

func (m *Manager) DeployCertificate(ctx context.Context, nodeID uint, req proto.DeployCertificateRequest) (proto.DeployCertificateResponse, error) {
	var out proto.DeployCertificateResponse
	err := m.doJSON(ctx, nodeID, http.MethodPut, "/v1/certificates/"+url.PathEscape(req.ID), req, &out)
	return out, err
}

func (m *Manager) DeleteCertificate(ctx context.Context, nodeID uint, id string) error {
	return m.doJSON(ctx, nodeID, http.MethodDelete, "/v1/certificates/"+url.PathEscape(id), nil, nil)
}

func (m *Manager) CoreAction(ctx context.Context, nodeID uint, coreType proto.CoreType, action string) (proto.CoreStatus, error) {
	var out proto.CoreStatus
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/cores/action", proto.CoreActionRequest{CoreType: coreType, Action: action}, &out)
	return out, err
}

func (m *Manager) ApplyState(ctx context.Context, nodeID uint, spec proto.DesiredCoreSpec) (proto.ApplyStateResponse, error) {
	var out proto.ApplyStateResponse
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/state/apply", spec, &out)
	return out, err
}

func (m *Manager) CoreLogs(ctx context.Context, nodeID uint, coreType proto.CoreType, lines int) ([]string, error) {
	var out []string
	q := fmt.Sprintf("/v1/cores/logs?coreType=%s&lines=%d", url.QueryEscape(string(coreType)), lines)
	err := m.doJSON(ctx, nodeID, http.MethodGet, q, nil, &out)
	return out, err
}

func (m *Manager) ProbeInboundPort(ctx context.Context, nodeID uint, req proto.InboundPortProbe) (proto.InboundPortProbeResult, error) {
	var out proto.InboundPortProbeResult
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/probe/inbound-port", req, &out)
	return out, err
}

func (m *Manager) ProbeReality(ctx context.Context, nodeID uint, req proto.RealityProbeRequest) (proto.RealityProbeResponse, error) {
	var out proto.RealityProbeResponse
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/probe/reality", req, &out)
	return out, err
}

func (m *Manager) ProbeOutbound(ctx context.Context, nodeID uint, req proto.OutboundProbeRequest) (proto.OutboundProbeResponse, error) {
	var out proto.OutboundProbeResponse
	err := m.doJSON(ctx, nodeID, http.MethodPost, "/v1/probe/outbound", req, &out)
	return out, err
}

func (m *Manager) SetACMEHTTP01(ctx context.Context, nodeID uint, req proto.ACMEHTTP01ChallengeRequest) (proto.ACMEHTTP01ChallengeResponse, error) {
	var out proto.ACMEHTTP01ChallengeResponse
	err := m.doJSON(ctx, nodeID, http.MethodPut, "/v1/acme/http01", req, &out)
	return out, err
}

func (m *Manager) DeleteACMEHTTP01(ctx context.Context, nodeID uint, token string) error {
	return m.doJSON(ctx, nodeID, http.MethodDelete, "/v1/acme/http01/"+url.PathEscape(token), nil, nil)
}
