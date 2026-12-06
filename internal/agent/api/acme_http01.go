package api

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/hurried9326/mcui/pkg/proto"
)

var acmeTokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,128}$`)

type acmeChallengeEntry struct {
	keyAuth   string
	expiresAt time.Time
}

type acmeHTTP01Responder struct {
	mu         sync.Mutex
	listenAddr string
	challenges map[string]acmeChallengeEntry
	srv        *http.Server
	ln         net.Listener
	timer      *time.Timer
}

func newACMEHTTP01Responder(listenAddr string) *acmeHTTP01Responder {
	if strings.TrimSpace(listenAddr) == "" {
		listenAddr = ":80"
	}
	return &acmeHTTP01Responder{
		listenAddr: listenAddr,
		challenges: make(map[string]acmeChallengeEntry),
	}
}

func (a *acmeHTTP01Responder) Set(token, keyAuth string) (bool, string) {
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.pruneLocked(now)
	a.challenges[token] = acmeChallengeEntry{
		keyAuth:   keyAuth,
		expiresAt: now.Add(5 * time.Minute),
	}
	a.resetTimerLocked()
	if a.srv != nil {
		return true, ""
	}
	ln, err := net.Listen("tcp", a.listenAddr)
	if err != nil {
		// Port 80 may already be occupied by Nginx/Caddy/Master reverse-proxying /.well-known/acme-challenge/.
		delete(a.challenges, token)
		return false, err.Error()
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/acme-challenge/{token}", a.serveChallenge)
	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      5 * time.Second,
	}
	a.ln = ln
	a.srv = srv
	go func() {
		_ = srv.Serve(ln)
	}()
	return true, ""
}

func (a *acmeHTTP01Responder) Delete(token string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.challenges, token)
	a.pruneLocked(time.Now())
	if len(a.challenges) == 0 {
		a.stopLocked()
		return
	}
	a.resetTimerLocked()
}

func (a *acmeHTTP01Responder) Close() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.challenges = make(map[string]acmeChallengeEntry)
	a.stopLocked()
}

func (a *acmeHTTP01Responder) serveChallenge(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	now := time.Now()
	a.mu.Lock()
	entry, ok := a.challenges[token]
	if ok && now.After(entry.expiresAt) {
		delete(a.challenges, token)
		ok = false
	}
	a.mu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(entry.keyAuth))
}

func (a *acmeHTTP01Responder) pruneLocked(now time.Time) {
	for tok, entry := range a.challenges {
		if now.After(entry.expiresAt) {
			delete(a.challenges, tok)
		}
	}
}

func (a *acmeHTTP01Responder) resetTimerLocked() {
	if a.timer != nil {
		a.timer.Stop()
	}
	a.timer = time.AfterFunc(5*time.Minute, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.pruneLocked(time.Now())
		if len(a.challenges) == 0 {
			a.stopLocked()
		}
	})
}

func (a *acmeHTTP01Responder) stopLocked() {
	if a.timer != nil {
		a.timer.Stop()
		a.timer = nil
	}
	if a.srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = a.srv.Shutdown(ctx)
		cancel()
		a.srv = nil
	}
	if a.ln != nil {
		_ = a.ln.Close()
		a.ln = nil
	}
}

func (s *Server) handleSetACMEHTTP01(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
	var req proto.ACMEHTTP01ChallengeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	req.Token = strings.TrimSpace(req.Token)
	req.KeyAuth = strings.TrimSpace(req.KeyAuth)
	if !acmeTokenPattern.MatchString(req.Token) || req.KeyAuth == "" || len(req.KeyAuth) > 1024 {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: errors.New("invalid ACME HTTP-01 challenge payload").Error()})
		return
	}
	listening, msg := s.acmeHTTP01.Set(req.Token, req.KeyAuth)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.ACMEHTTP01ChallengeResponse]{
		Success: true,
		Obj: proto.ACMEHTTP01ChallengeResponse{
			Listening: listening,
			Message:   msg,
		},
	})
}

func (s *Server) handleDeleteACMEHTTP01(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(r.PathValue("token"))
	if !acmeTokenPattern.MatchString(token) {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "invalid ACME token"})
		return
	}
	s.acmeHTTP01.Delete(token)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[bool]{Success: true, Obj: true})
}
