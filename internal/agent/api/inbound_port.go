package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"syscall"
	"time"

	"github.com/hurried9326/mcui/internal/agent/core"
	"github.com/hurried9326/mcui/pkg/proto"
)

func (s *Server) handleInboundPortProbe(w http.ResponseWriter, r *http.Request) {
	var req proto.InboundPortProbe
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "invalid port probe"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	var result proto.InboundPortProbeResult
	if err := core.ProbeInbound(ctx, req); err != nil {
		if !errors.Is(err, syscall.EADDRINUSE) {
			writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
			return
		}
		result.Conflict = err.Error()
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.InboundPortProbeResult]{Success: true, Obj: result})
}
