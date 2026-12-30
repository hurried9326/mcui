package server

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/pkg/proto"
)

func writeRawJSON(w http.ResponseWriter, v any) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

// --- Inbound Reorder, Clone & Move ---

func (s *Server) handleReorderInbounds(w http.ResponseWriter, r *http.Request, user *model.User) {
	var body struct {
		OrderedIDs []uint `json:"orderedIds"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := s.inboundSvc.ReorderInbounds(body.OrderedIDs); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "inbound.reorder", "inbounds", fmt.Sprintf("count=%d", len(body.OrderedIDs)), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[any]{Success: true, Msg: "inbounds reordered"})
}

func (s *Server) handleCloneInbound(w http.ResponseWriter, r *http.Request, user *model.User) {
	id, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var in service.CloneInboundInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	cloned, err := s.inboundSvc.CloneInbound(r.Context(), id, in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "inbound.clone", cloned.Remark,
		fmt.Sprintf("sourceId=%d targetNodeId=%d port=%d", id, cloned.NodeID, cloned.Port), true)
	writeJSON(w, http.StatusCreated, proto.APIEnvelope[*model.Inbound]{Success: true, Obj: cloned})
}

func (s *Server) handleMoveInbound(w http.ResponseWriter, r *http.Request, user *model.User) {
	id, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var in service.MoveInboundInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	moved, err := s.inboundSvc.MoveInbound(r.Context(), id, in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "inbound.move", moved.Remark,
		fmt.Sprintf("inboundId=%d targetNodeId=%d port=%d", moved.ID, moved.NodeID, moved.Port), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*model.Inbound]{Success: true, Obj: moved})
}

// --- Host Override Rules ---

func (s *Server) handleListAllHostRules(w http.ResponseWriter, _ *http.Request, _ *model.User) {
	s.writeHostRules(w, 0)
}

func (s *Server) handleListHostRules(w http.ResponseWriter, r *http.Request, _ *model.User) {
	inboundID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	s.writeHostRules(w, inboundID)
}

func (s *Server) writeHostRules(w http.ResponseWriter, inboundID uint) {
	rules, err := s.hostRuleSvc.ListByInbound(inboundID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[[]model.InboundHostRule]{Success: true, Obj: rules})
}

func (s *Server) handleCreateHostRule(w http.ResponseWriter, r *http.Request, user *model.User) {
	inboundID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var in service.HostRuleInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	rule, err := s.hostRuleSvc.Create(inboundID, in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "host_rule.create", fmt.Sprintf("inbound#%d", inboundID), rule.Address, true)
	writeJSON(w, http.StatusCreated, proto.APIEnvelope[*model.InboundHostRule]{Success: true, Obj: rule})
}

func (s *Server) handleUpdateHostRule(w http.ResponseWriter, r *http.Request, user *model.User) {
	id, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var in service.HostRuleInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	rule, err := s.hostRuleSvc.Update(id, in)
	if err != nil {
		writeGormErr(w, err)
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "host_rule.update", fmt.Sprintf("rule#%d", id), rule.Address, true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*model.InboundHostRule]{Success: true, Obj: rule})
}

func (s *Server) handleDeleteHostRule(w http.ResponseWriter, r *http.Request, user *model.User) {
	id, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	if err := s.hostRuleSvc.Delete(id); err != nil {
		writeGormErr(w, err)
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "host_rule.delete", fmt.Sprintf("rule#%d", id), "deleted", true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[any]{Success: true})
}

func (s *Server) handleReorderHostRules(w http.ResponseWriter, r *http.Request, user *model.User) {
	inboundID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		OrderedIDs []uint `json:"orderedIds"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if err := s.hostRuleSvc.Reorder(inboundID, body.OrderedIDs); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "host_rule.reorder", fmt.Sprintf("inbound#%d", inboundID), fmt.Sprintf("count=%d", len(body.OrderedIDs)), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[any]{Success: true})
}

// --- REALITY Watch & Target Scanner ---

func (s *Server) handleListRealityWatches(w http.ResponseWriter, _ *http.Request, _ *model.User) {
	watches, err := s.realityWatchSvc.ListWatches()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[map[uint]service.RealityWatchView]{Success: true, Obj: watches})
}

func (s *Server) handleGetRealityWatch(w http.ResponseWriter, r *http.Request, _ *model.User) {
	inboundID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	view, err := s.realityWatchSvc.GetWatch(inboundID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*service.RealityWatchView]{Success: true, Obj: view})
}

func (s *Server) handleSaveRealityWatch(w http.ResponseWriter, r *http.Request, user *model.User) {
	inboundID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var in service.RealityWatchInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	view, err := s.realityWatchSvc.SaveWatch(inboundID, in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "reality_watch.save", fmt.Sprintf("inbound#%d", inboundID),
		fmt.Sprintf("enabled=%v autoSwitch=%v spares=%d", view.Enabled, view.AutoSwitch, len(view.Spares)), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*service.RealityWatchView]{Success: true, Obj: view})
}

func (s *Server) handleCheckRealityWatch(w http.ResponseWriter, r *http.Request, _ *model.User) {
	inboundID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	view, err := s.realityWatchSvc.CheckNow(r.Context(), inboundID)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*service.RealityWatchView]{Success: true, Obj: view})
}

func (s *Server) handleScanRealityTargets(w http.ResponseWriter, r *http.Request, _ *model.User) {
	var body struct {
		NodeID  uint     `json:"nodeId"`
		Targets []string `json:"targets"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	results, err := s.realityWatchSvc.ScanTargets(r.Context(), body.NodeID, body.Targets)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[[]proto.RealityProbeResponse]{Success: true, Obj: results})
}

// --- Outbound Connectivity / Latency Probing ---

func (s *Server) handleProbeNodeOutbounds(w http.ResponseWriter, r *http.Request, _ *model.User) {
	nodeID, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var in service.ProbeOutboundsInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	results, err := s.outboundProbeSvc.ProbeNodeOutbounds(r.Context(), nodeID, in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[[]proto.OutboundProbeResponse]{Success: true, Obj: results})
}

// --- Scoped API Tokens ---

func (s *Server) handleListAPITokens(w http.ResponseWriter, _ *http.Request, _ *model.User) {
	tokens, err := s.apiTokenSvc.List()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[[]model.APIToken]{Success: true, Obj: tokens})
}

func (s *Server) handleCreateAPIToken(w http.ResponseWriter, r *http.Request, user *model.User) {
	var in service.CreateAPITokenInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	created, err := s.apiTokenSvc.Create(in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "api_token.create", created.Token.Name,
		fmt.Sprintf("scope=%s prefix=%s", created.Token.Scope, created.Token.Prefix), true)
	writeJSON(w, http.StatusCreated, proto.APIEnvelope[*service.CreatedAPIToken]{Success: true, Obj: created})
}

func (s *Server) handleToggleAPIToken(w http.ResponseWriter, r *http.Request, user *model.User) {
	id, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		Enabled bool `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	tok, err := s.apiTokenSvc.SetEnabled(id, body.Enabled)
	if err != nil {
		writeGormErr(w, err)
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "api_token.toggle", tok.Name, fmt.Sprintf("enabled=%v", tok.Enabled), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*model.APIToken]{Success: true, Obj: tok})
}

func (s *Server) handleDeleteAPIToken(w http.ResponseWriter, r *http.Request, user *model.User) {
	id, ok := parseUintParam(w, r, "id")
	if !ok {
		return
	}
	if err := s.apiTokenSvc.Delete(id); err != nil {
		writeGormErr(w, err)
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "api_token.delete", fmt.Sprintf("token#%d", id), "deleted", true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[any]{Success: true})
}

// --- LDAP Directory Sync ---

func (s *Server) handleGetLDAPSettings(w http.ResponseWriter, _ *http.Request, _ *model.User) {
	cfg, err := s.ldapSvc.GetSettings()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[service.LDAPSettings]{Success: true, Obj: cfg})
}

func (s *Server) handleUpdateLDAPSettings(w http.ResponseWriter, r *http.Request, user *model.User) {
	var in service.LDAPSettings
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	cfg, err := s.ldapSvc.UpdateSettings(in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "settings.ldap", cfg.Host,
		fmt.Sprintf("enabled=%v baseDN=%s", cfg.Enabled, cfg.BaseDN), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[service.LDAPSettings]{Success: true, Obj: cfg})
}

func (s *Server) handleTestLDAP(w http.ResponseWriter, r *http.Request, _ *model.User) {
	var in service.LDAPSettings
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	res, err := s.ldapSvc.TestConnection(r.Context(), &in)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*service.LDAPTestResult]{Success: true, Obj: res})
}

func (s *Server) handleSyncLDAPNow(w http.ResponseWriter, r *http.Request, user *model.User) {
	report, err := s.ldapSvc.SyncNow(r.Context())
	if err != nil {
		s.auditSvc.Record(user.Username, s.clientIP(r), "ldap.sync", "ldap", err.Error(), false)
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	s.auditSvc.Record(user.Username, s.clientIP(r), "ldap.sync", "ldap",
		fmt.Sprintf("scanned=%d created=%d enabled=%d disabled=%d", report.Scanned, report.Created, report.Enabled, report.Disabled), true)
	writeJSON(w, http.StatusOK, proto.APIEnvelope[*service.LDAPSyncReport]{Success: true, Obj: report})
}
