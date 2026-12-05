package sub

import (
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestHostRuleExpansionAndOrdering(t *testing.T) {
	gdb, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := gdb.AutoMigrate(&model.Node{}, &model.Inbound{}, &model.Client{}, &model.ClientInbound{}, &model.InboundHostRule{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	node := model.Node{Name: "tokyo", PublicHost: "origin.example.com", Enabled: true}
	gdb.Create(&node)

	ib := model.Inbound{
		NodeID:         node.ID,
		CoreType:       proto.CoreXray,
		Tag:            "ib-1",
		Remark:         "JP-WS",
		Enable:         true,
		SortOrder:      10,
		Port:           8443,
		Protocol:       proto.ProtocolVLESS,
		Settings:       `{"decryption":"none"}`,
		StreamSettings: `{"network":"ws","security":"tls","wsSettings":{"path":"/origin","headers":{"Host":"origin.example.com"}},"tlsSettings":{"serverName":"origin.example.com"}}`,
	}
	gdb.Create(&ib)

	cl := model.Client{
		Email:  "bob@example.com",
		SubID:  "sub-bob-1",
		UUID:   "11111111-2222-3333-4444-555555555555",
		Flow:   "xtls-rprx-vision",
		Enable: true,
	}
	gdb.Create(&cl)
	gdb.Create(&model.ClientInbound{ClientID: cl.ID, InboundID: ib.ID, FlowOverride: "none"})

	// Attach two host rules (first has 2 addresses, second excludes clash)
	gdb.Create(&model.InboundHostRule{
		InboundID:     ib.ID,
		Enable:        true,
		SortOrder:     0,
		Remark:        "CF-CDN",
		Address:       "cdn1.example.com\ncdn2.example.com",
		Port:          443,
		Security:      "tls",
		SNI:           "sni.example.com",
		HostHeader:    "ws.example.com",
		Path:          "/edge",
		AllowInsecure: "true",
	})
	gdb.Create(&model.InboundHostRule{
		InboundID:       ib.ID,
		Enable:          true,
		SortOrder:       10,
		Remark:          "Relay-RawOnly",
		Address:         "relay.example.com",
		Port:            20001,
		Security:        "same",
		ExcludeSubTypes: "clash,singbox",
	})

	svc := NewService(gdb)
	bundle, err := svc.BuildBySubID(cl.SubID)
	if err != nil {
		t.Fatalf("build bundle: %v", err)
	}
	if len(bundle.Links) != 3 {
		t.Fatalf("expected 3 expanded raw links, got %d: %v", len(bundle.Links), bundle.Links)
	}
	if !strings.Contains(bundle.Links[0], "cdn1.example.com:443") ||
		!strings.Contains(bundle.Links[0], "sni=sni.example.com") ||
		!strings.Contains(bundle.Links[0], "host=ws.example.com") ||
		!strings.Contains(bundle.Links[0], "path=%2Fedge") ||
		!strings.Contains(bundle.Links[0], "allowInsecure=1") ||
		strings.Contains(bundle.Links[0], "flow=") {
		t.Fatalf("unexpected overridden link[0]: %s", bundle.Links[0])
	}

	clashYAML := BuildClashYAML(bundle, nil)
	if strings.Contains(clashYAML, "Relay-RawOnly") {
		t.Fatalf("expected Relay-RawOnly excluded from Clash YAML")
	}
	if !strings.Contains(clashYAML, "cdn1.example.com") || !strings.Contains(clashYAML, "skip-cert-verify: true") {
		t.Fatalf("expected CDN override in Clash YAML:\n%s", clashYAML)
	}

	infoEN := BuildSubscriptionInfoWithLang(bundle, "https://panel.example.com", "/sub", "", "en")
	if infoEN.StatusText != "Active" {
		t.Fatalf("expected English status text, got %q", infoEN.StatusText)
	}
	htmlEN, err := RenderSubscriptionHTMLWithLang(infoEN, "en")
	if err != nil || !strings.Contains(string(htmlEN), "Available Nodes") {
		t.Fatalf("expected English subscription HTML page, err=%v", err)
	}
}
