package server

import (
	"net/http"

	"github.com/hurried9326/mcui/internal/master/model"
)

func buildOpenAPISpec() map[string]any {
	op := func(summary, tag, scope string, body bool) map[string]any {
		m := map[string]any{
			"summary":  summary,
			"tags":     []string{tag},
			"security": []map[string][]string{{"bearerAuth": {scope}}},
			"responses": map[string]any{
				"200": map[string]any{"description": "Success envelope `{success, msg, obj}`"},
				"401": map[string]any{"description": "Unauthorized"},
				"403": map[string]any{"description": "Insufficient token scope"},
			},
		}
		if body {
			m["requestBody"] = map[string]any{
				"required": true,
				"content": map[string]any{
					"application/json": map[string]any{
						"schema": map[string]any{"type": "object"},
					},
				},
			}
		}
		return m
	}

	return map[string]any{
		"openapi": "3.0.3",
		"info": map[string]any{
			"title":       "MCUI Control Plane API",
			"version":     "1.4.0",
			"description": "Lightweight distributed multi-node, multi-core proxy management panel REST API. Authenticate using session cookie or `Authorization: Bearer <token>` (session JWT or scoped `mcui_...` API token).",
		},
		"components": map[string]any{
			"securitySchemes": map[string]any{
				"bearerAuth": map[string]any{
					"type":         "http",
					"scheme":       "bearer",
					"bearerFormat": "MCUI Session or Scoped API Token (mcui_...)",
				},
			},
			"schemas": map[string]any{
				"APIEnvelope": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"success": map[string]any{"type": "boolean"},
						"msg":     map[string]any{"type": "string"},
						"obj":     map[string]any{},
					},
				},
			},
		},
		"paths": map[string]any{
			"/api/auth/login": map[string]any{
				"post": map[string]any{
					"summary":   "Admin login (supports TOTP 2FA)",
					"tags":      []string{"Auth"},
					"responses": map[string]any{"200": map[string]any{"description": "Session token & user info"}},
				},
			},
			"/api/auth/me": map[string]any{
				"get": op("Get current authenticated principal", "Auth", "monitor", false),
			},
			"/api/overview": map[string]any{
				"get": op("Cluster overview KPIs (nodes, cores, inbounds, clients, traffic)", "Monitoring", "monitor", false),
			},
			"/api/overview/analytics": map[string]any{
				"get": op("Time-series traffic & node uptime analytics (?range=24h|7d|30d)", "Monitoring", "monitor", false),
			},
			"/api/nodes": map[string]any{
				"get":  op("List all nodes with telemetry and core slots", "Nodes", "monitor", false),
				"post": op("Create a new node and generate enrollment token", "Nodes", "admin", true),
			},
			"/api/nodes/{id}": map[string]any{
				"get":    op("Get node details", "Nodes", "monitor", false),
				"put":    op("Update node metadata", "Nodes", "admin", true),
				"delete": op("Delete node", "Nodes", "admin", false),
			},
			"/api/nodes/{id}/reconcile": map[string]any{
				"post": op("Force push desired core configs to node", "Nodes", "admin", false),
			},
			"/api/nodes/{id}/probe-outbounds": map[string]any{
				"post": op("Probe node Xray or sing-box outbound connectivity & latency", "Routing", "admin", true),
			},
			"/api/nodes/{id}/xray-config": map[string]any{
				"get":    op("Get per-node Xray routing/outbounds/DNS config", "Routing", "readonly", false),
				"put":    op("Update per-node Xray routing/outbounds/DNS config", "Routing", "admin", true),
				"delete": op("Reset per-node Xray config to default", "Routing", "admin", false),
			},
			"/api/nodes/{id}/singbox-config": map[string]any{
				"get":    op("Get per-node sing-box routing/outbounds/DNS config", "Routing", "readonly", false),
				"put":    op("Update per-node sing-box routing/outbounds/DNS config", "Routing", "admin", true),
				"delete": op("Reset per-node sing-box config to default", "Routing", "admin", false),
			},
			"/api/inbounds": map[string]any{
				"get":  op("List inbounds (ordered by custom sortOrder)", "Inbounds", "readonly", false),
				"post": op("Create inbound", "Inbounds", "admin", true),
			},
			"/api/inbounds/reorder": map[string]any{
				"put": op("Update custom inbound display & subscription order", "Inbounds", "admin", true),
			},
			"/api/inbounds/{id}": map[string]any{
				"put":    op("Update inbound", "Inbounds", "admin", true),
				"delete": op("Delete inbound", "Inbounds", "admin", false),
			},
			"/api/inbounds/{id}/clone": map[string]any{
				"post": op("Clone inbound to the same or another node", "Inbounds", "admin", true),
			},
			"/api/inbounds/{id}/move": map[string]any{
				"post": op("Migrate inbound (with client bindings & host rules) to another node", "Inbounds", "admin", true),
			},
			"/api/inbounds/{id}/host-rules": map[string]any{
				"get":  op("List Host override rules for an inbound", "Host Rules", "readonly", false),
				"post": op("Create a Host override rule for an inbound", "Host Rules", "admin", true),
			},
			"/api/inbounds/{id}/host-rules/reorder": map[string]any{
				"put": op("Reorder Host override rules for an inbound", "Host Rules", "admin", true),
			},
			"/api/host-rules/{id}": map[string]any{
				"put":    op("Update Host override rule", "Host Rules", "admin", true),
				"delete": op("Delete Host override rule", "Host Rules", "admin", false),
			},
			"/api/inbounds/{id}/reality-watch": map[string]any{
				"get": op("Get REALITY Watch config and status for an inbound", "REALITY Watch", "readonly", false),
				"put": op("Save REALITY Watch config and spare targets", "REALITY Watch", "admin", true),
			},
			"/api/inbounds/{id}/reality-watch/check": map[string]any{
				"post": op("Run immediate REALITY target TLS 1.3 probe from node", "REALITY Watch", "admin", false),
			},
			"/api/xray/reality-scan": map[string]any{
				"post": op("Scan candidate REALITY camouflage targets from a node", "REALITY Watch", "admin", true),
			},
			"/api/clients": map[string]any{
				"get":  op("List global clients (including per-inbound flowOverrides)", "Clients", "readonly", false),
				"post": op("Create global client", "Clients", "admin", true),
			},
			"/api/clients/{id}": map[string]any{
				"put":    op("Update client and inbound bindings/flowOverrides", "Clients", "admin", true),
				"delete": op("Delete client", "Clients", "admin", false),
			},
			"/api/clients/{id}/subscription": map[string]any{
				"get": op("Preview client subscription bundle", "Clients", "readonly", false),
			},
			"/api/certificates": map[string]any{
				"get":  op("List managed ACME certificates (domain & dual-stack IP)", "Certificates", "readonly", false),
				"post": op("Issue new ACME certificate", "Certificates", "admin", true),
			},
			"/api/tokens": map[string]any{
				"get":  op("List scoped API tokens", "Ecosystem", "admin", false),
				"post": op("Create a scoped API token (admin | readonly | monitor)", "Ecosystem", "admin", true),
			},
			"/api/tokens/{id}": map[string]any{
				"patch":  op("Enable or disable an API token", "Ecosystem", "admin", true),
				"delete": op("Revoke and delete an API token", "Ecosystem", "admin", false),
			},
			"/api/settings/ldap": map[string]any{
				"get": op("Get LDAP/LDAPS directory sync settings", "Ecosystem", "admin", false),
				"put": op("Update LDAP/LDAPS directory sync settings", "Ecosystem", "admin", true),
			},
			"/api/settings/ldap/test": map[string]any{
				"post": op("Test LDAP/LDAPS connection & preview matched users", "Ecosystem", "admin", true),
			},
			"/api/settings/ldap/sync": map[string]any{
				"post": op("Trigger immediate LDAP user synchronization", "Ecosystem", "admin", false),
			},
			"/api/openapi.json": map[string]any{
				"get": op("Download OpenAPI 3.0.3 JSON specification", "Ecosystem", "readonly", false),
			},
		},
	}
}

func (s *Server) handleOpenAPISpec(w http.ResponseWriter, _ *http.Request, _ *model.User) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	writeRawJSON(w, buildOpenAPISpec())
}
