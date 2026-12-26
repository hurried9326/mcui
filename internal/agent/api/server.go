package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

const maxSelfUpdateBytes = 128 << 20

type SelfUpdateConfig struct {
	MasterClient   *http.Client
	OnRestart      func()
	ExecPath       string
	BinaryURL      string
	CertificateDir string
	PortHops       *PortHopManager
}

type Server struct {
	cores         *core.Manager
	portHops      *PortHopManager
	acmeHTTP01    *acmeHTTP01Responder
	onChanged     func()
	selfUpdate    SelfUpdateConfig
	updateMu      sync.Mutex
	certificateMu sync.Mutex
	updating      bool
}

func NewServer(cores *core.Manager, onChanged func(), selfUpdate ...SelfUpdateConfig) *Server {
	var cfg SelfUpdateConfig
	if len(selfUpdate) > 0 {
		cfg = selfUpdate[0]
	}
	portHops := cfg.PortHops
	if portHops == nil {
		portHops = newPortHopManager()
	}
	return &Server{
		cores:      cores,
		portHops:   portHops,
		acmeHTTP01: newACMEHTTP01Responder(":80"),
		onChanged:  onChanged,
		selfUpdate: cfg,
	}
}

// Close releases temporary resources owned by the API server (such as any ephemeral ACME HTTP-01 listener).
func (s *Server) Close() {
	if s.acmeHTTP01 != nil {
		s.acmeHTTP01.Close()
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/ping", s.handlePing)
	mux.HandleFunc("GET /v1/cores", s.handleListCores)
	mux.HandleFunc("POST /v1/cores/install", s.handleInstallCore)
	mux.HandleFunc("POST /v1/cores/install-archive", s.handleInstallCoreArchive)
	mux.HandleFunc("POST /v1/cores/uninstall", s.handleUninstallCore)
	mux.HandleFunc("POST /v1/cores/action", s.handleCoreAction)
	mux.HandleFunc("POST /v1/state/apply", s.handleApplyState)
	mux.HandleFunc("GET /v1/cores/logs", s.handleCoreLogs)
	mux.HandleFunc("POST /v1/agent/update", s.handleSelfUpdate)
	mux.HandleFunc("PUT /v1/certificates/{id}", s.handleDeployCertificate)
	mux.HandleFunc("DELETE /v1/certificates/{id}", s.handleDeleteCertificate)
	mux.HandleFunc("PUT /v1/acme/http01", s.handleSetACMEHTTP01)
	mux.HandleFunc("DELETE /v1/acme/http01/{token}", s.handleDeleteACMEHTTP01)
	mux.HandleFunc("POST /v1/probe/inbound-port", s.handleInboundPortProbe)
	mux.HandleFunc("POST /v1/probe/reality", s.handleProbeReality)
	mux.HandleFunc("POST /v1/probe/outbound", s.handleProbeOutbound)
	return mux
}

func writeJSON[T any](w http.ResponseWriter, status int, env proto.APIEnvelope[T]) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(env)
}

func (s *Server) notify() {
	if s.onChanged != nil {
		s.onChanged()
	}
}

func (s *Server) handlePing(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, proto.APIEnvelope[string]{Success: true, Obj: "pong"})
}

func (s *Server) handleListCores(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, proto.APIEnvelope[[]proto.CoreStatus]{
		Success: true,
		Obj:     s.cores.AllStatuses(),
	})
}

func (s *Server) handleInstallCore(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var req proto.InstallCoreRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	drv, err := s.cores.Get(req.CoreType)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}

	// Run asynchronously so large GitHub release downloads don't block the RPC stream,
	// while immediate heartbeat notifications stream progress back to the Master UI.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		s.notify()
		_ = drv.Install(ctx, req)
		s.notify()
	}()

	writeJSON(w, http.StatusAccepted, proto.APIEnvelope[proto.CoreStatus]{
		Success: true,
		Msg:     "installation started",
		Obj:     drv.Status(),
	})
}

func (s *Server) handleInstallCoreArchive(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-MCUI-Core-Type") != string(proto.CoreSingbox) {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "archive install is only supported for sing-box"})
		return
	}
	version := strings.TrimSpace(r.Header.Get("X-MCUI-Core-Version"))
	checksum := strings.TrimSpace(r.Header.Get("X-MCUI-Core-SHA256"))
	if version == "" || checksum == "" {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "version and SHA-256 headers are required"})
		return
	}
	drv, err := s.cores.Get(proto.CoreSingbox)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if drv.Status().State == proto.CoreInstalling {
		writeJSON(w, http.StatusConflict, proto.APIEnvelope[any]{Msg: "sing-box installation already in progress"})
		return
	}
	archive, err := os.CreateTemp("", "mcui-sing-box-*.tar.gz")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	archivePath := archive.Name()
	defer archive.Close()
	const maxArchiveSize = 256 << 20
	r.Body = http.MaxBytesReader(w, r.Body, maxArchiveSize+1)
	written, err := io.Copy(archive, io.LimitReader(r.Body, maxArchiveSize+1))
	if err != nil || written > maxArchiveSize {
		_ = os.Remove(archivePath)
		if err == nil {
			err = errors.New("sing-box archive too large")
		}
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := archive.Sync(); err != nil {
		_ = os.Remove(archivePath)
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := archive.Close(); err != nil {
		_ = os.Remove(archivePath)
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	installReq := proto.InstallCoreRequest{CoreType: proto.CoreSingbox, Version: version, SHA256: checksum, ArchivePath: archivePath}
	go func() {
		defer os.Remove(archivePath)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		s.notify()
		_ = drv.Install(ctx, installReq)
		s.notify()
	}()
	writeJSON(w, http.StatusAccepted, proto.APIEnvelope[proto.CoreStatus]{Success: true, Msg: "installation started", Obj: drv.Status()})
}

func (s *Server) handleUninstallCore(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var req proto.UninstallCoreRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	drv, err := s.cores.Get(req.CoreType)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := drv.Uninstall(r.Context()); err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := s.portHops.ClearCore(r.Context(), req.CoreType); err != nil {
		slog.Warn("failed to clear Hysteria 2 port-hop rules on uninstall", "core", req.CoreType, "err", err)
	}
	s.notify()
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.CoreStatus]{Success: true, Obj: drv.Status()})
}

func (s *Server) handleCoreAction(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var req proto.CoreActionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	drv, err := s.cores.Get(req.CoreType)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	switch req.Action {
	case "start":
		err = drv.Start(r.Context())
		if err == nil {
			if hopErr := s.portHops.SetCoreRunning(r.Context(), req.CoreType, true); hopErr != nil {
				slog.Warn("failed to restore Hysteria 2 port-hop rules on start", "core", req.CoreType, "err", hopErr)
			}
		}
	case "stop":
		err = drv.Stop(r.Context())
		if err == nil {
			if hopErr := s.portHops.SetCoreRunning(r.Context(), req.CoreType, false); hopErr != nil {
				slog.Warn("failed to clear Hysteria 2 port-hop rules on stop", "core", req.CoreType, "err", hopErr)
			}
		}
	case "restart":
		err = drv.Restart(r.Context())
		if err == nil {
			if hopErr := s.portHops.SetCoreRunning(r.Context(), req.CoreType, true); hopErr != nil {
				slog.Warn("failed to sync Hysteria 2 port-hop rules on restart", "core", req.CoreType, "err", hopErr)
			}
		} else if drv.Status().State != proto.CoreRunning {
			_ = s.portHops.SetCoreRunning(r.Context(), req.CoreType, false)
		}
	default:
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "unknown action"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.notify()
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.CoreStatus]{Success: true, Obj: drv.Status()})
}

func (s *Server) handleApplyState(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	var spec proto.DesiredCoreSpec
	if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	drv, err := s.cores.Get(spec.CoreType)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	res, err := drv.ApplyState(r.Context(), spec)
	if err != nil {
		if drv.Status().State != proto.CoreRunning {
			_ = s.portHops.SetCoreRunning(r.Context(), spec.CoreType, false)
		}
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := s.portHops.sync(r.Context(), spec.CoreType, spec); err != nil {
		writeJSON(w, http.StatusBadGateway, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.notify()
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.ApplyStateResponse]{Success: true, Obj: res})
}

func (s *Server) handleCoreLogs(w http.ResponseWriter, r *http.Request) {
	ct := proto.CoreType(r.URL.Query().Get("coreType"))
	lines, _ := strconv.Atoi(r.URL.Query().Get("lines"))
	if lines <= 0 {
		lines = 200
	}
	drv, err := s.cores.Get(ct)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[[]string]{
		Success: true,
		Obj:     drv.RecentLogs(lines),
	})
}

func (s *Server) handleSelfUpdate(w http.ResponseWriter, r *http.Request) {
	if s.selfUpdate.MasterClient == nil {
		writeJSON(w, http.StatusNotImplemented, proto.APIEnvelope[any]{Msg: "self-update is not enabled"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var req proto.AgentUpdateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	req.Version = strings.TrimSpace(req.Version)
	req.SHA256 = strings.ToLower(strings.TrimSpace(req.SHA256))
	if req.Version == "" || req.Size <= 0 || req.Size > maxSelfUpdateBytes || len(req.SHA256) != 64 {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "invalid agent update request"})
		return
	}

	s.updateMu.Lock()
	if s.updating {
		s.updateMu.Unlock()
		writeJSON(w, http.StatusConflict, proto.APIEnvelope[any]{Msg: "agent self-update already in progress"})
		return
	}
	s.updating = true
	s.updateMu.Unlock()

	go func() {
		defer func() {
			s.updateMu.Lock()
			s.updating = false
			s.updateMu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		if err := s.PerformSelfUpdate(ctx, req); err != nil {
			slog.Error("agent self-update failed", "version", req.Version, "err", err)
			return
		}
		slog.Info("agent self-update binary applied, restarting process", "version", req.Version)
		if s.selfUpdate.OnRestart != nil {
			s.selfUpdate.OnRestart()
		}
	}()

	writeJSON(w, http.StatusAccepted, proto.APIEnvelope[any]{
		Success: true,
		Msg:     "agent self-update started",
	})
}

func (s *Server) PerformSelfUpdate(ctx context.Context, req proto.AgentUpdateRequest) error {
	execPath := s.selfUpdate.ExecPath
	if execPath == "" {
		var err error
		execPath, err = os.Executable()
		if err != nil {
			return fmt.Errorf("resolve executable path: %w", err)
		}
	}
	if resolved, err := filepath.EvalSymlinks(execPath); err == nil {
		execPath = resolved
	}

	binaryURL := s.selfUpdate.BinaryURL
	if binaryURL == "" {
		binaryURL = fmt.Sprintf(
			"http://master/internal/v1/agent-binary?version=%s&arch=%s",
			url.QueryEscape(req.Version),
			url.QueryEscape(runtime.GOARCH),
		)
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, binaryURL, nil)
	if err != nil {
		return err
	}
	resp, err := s.selfUpdate.MasterClient.Do(httpReq)
	if err != nil {
		return fmt.Errorf("download agent binary from master tunnel: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("master binary endpoint returned HTTP %d", resp.StatusCode)
	}

	dir := filepath.Dir(execPath)
	tmpFile, err := os.CreateTemp(dir, ".mcui-agent-update-*")
	if err != nil {
		return fmt.Errorf("create temp binary: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), io.LimitReader(resp.Body, maxSelfUpdateBytes+1))
	var syncErr error
	if copyErr == nil {
		syncErr = tmpFile.Sync()
	}
	closeErr := tmpFile.Close()
	if copyErr != nil {
		return fmt.Errorf("write temp binary: %w", copyErr)
	}
	if syncErr != nil {
		return fmt.Errorf("sync temp binary: %w", syncErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close temp binary: %w", closeErr)
	}
	if written != req.Size {
		return fmt.Errorf("binary size mismatch: got %d want %d", written, req.Size)
	}
	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if !strings.EqualFold(actualSHA, req.SHA256) {
		return fmt.Errorf("binary sha256 mismatch: got %s want %s", actualSHA, req.SHA256)
	}
	if err := os.Chmod(tmpPath, 0o755); err != nil {
		return fmt.Errorf("chmod temp binary: %w", err)
	}

	// Smoke-check the new binary before replacing the running executable.
	smokeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(smokeCtx, tmpPath, "-version").CombinedOutput()
	if err != nil {
		return fmt.Errorf("new binary smoke check failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	gotVer := strings.TrimPrefix(strings.TrimSpace(string(out)), "v")
	wantVer := strings.TrimPrefix(strings.TrimSpace(req.Version), "v")
	if gotVer == "" || (wantVer != "" && gotVer != wantVer) {
		return fmt.Errorf("new binary version mismatch: got %q want %q", strings.TrimSpace(string(out)), req.Version)
	}

	if err := os.Rename(tmpPath, execPath); err != nil {
		return fmt.Errorf("replace agent binary: %w", err)
	}
	cleanupTmp = false
	return nil
}
