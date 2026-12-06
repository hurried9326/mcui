package service_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/pkg/proto"
)

func TestPhase1PanelBasePathAllowlist(t *testing.T) {
	for _, bad := range []string{
		`"/evil"`,
		`/panel"onmouseover=alert(1)`,
		`/panel<script>`,
		`/panel'quote`,
		`/panel;semi`,
		`/panel=eq`,
		`/./panel`,
		`/a/../b`,
	} {
		if _, err := service.NormalizePanelBasePath(bad); err == nil {
			t.Fatalf("expected NormalizePanelBasePath(%q) to fail", bad)
		}
	}
	for _, good := range []string{"", "/", "/panel-1_v2.0", "admin/ui/"} {
		if _, err := service.NormalizePanelBasePath(good); err != nil {
			t.Fatalf("expected NormalizePanelBasePath(%q) to pass, got %v", good, err)
		}
	}
}

func TestPhase1SecretReuseBlockedOnTargetOrSecurityChange(t *testing.T) {
	gdb := openReleaseTestDB(t)

	// H3: LDAP secret reuse blocked when host, port, or TLS security downgrades
	ldapSvc := service.NewLDAPService(gdb, service.NewClientService(gdb, nil), nil)
	if _, err := ldapSvc.UpdateSettings(service.LDAPSettings{
		Enabled:      true,
		Host:         "ldap.example.com",
		Port:         636,
		UseTLS:       true,
		BindDN:       "cn=admin,dc=example,dc=com",
		BindPassword: "real-ldap-password",
		BaseDN:       "dc=example,dc=com",
	}); err != nil {
		t.Fatalf("seed ldap settings: %v", err)
	}
	for _, tc := range []service.LDAPSettings{
		{Host: "evil.example.com", Port: 636, UseTLS: true, BindDN: "cn=admin,dc=example,dc=com", BindPassword: "********", BaseDN: "dc=example,dc=com"},
		{Host: "ldap.example.com", Port: 389, UseTLS: false, BindDN: "cn=admin,dc=example,dc=com", BindPassword: "********", BaseDN: "dc=example,dc=com"},
		{Host: "ldap.example.com", Port: 636, UseTLS: true, InsecureSkipVerify: true, BindDN: "cn=admin,dc=example,dc=com", BindPassword: "********", BaseDN: "dc=example,dc=com"},
		{Host: "ldap.example.com", Port: 1636, UseTLS: true, BindDN: "cn=admin,dc=example,dc=com", BindPassword: "********", BaseDN: "dc=example,dc=com"},
	} {
		if _, err := ldapSvc.TestConnection(context.Background(), &tc); err == nil {
			t.Fatalf("expected TestConnection to reject masked secret reuse for %+v", tc)
		}
		if _, err := ldapSvc.UpdateSettings(tc); err == nil {
			t.Fatalf("expected UpdateSettings to reject masked secret reuse for %+v", tc)
		}
	}

	// H3: NotifyService secret reuse blocked on webhook URL / SMTP host/TLS changes
	notifySvc := service.NewNotifyService(gdb)
	if _, err := notifySvc.UpdateSettings(service.NotificationSettings{
		WebhookEnabled: true,
		WebhookURL:     "https://hooks.example.com/notify",
		WebhookSecret:  "real-webhook-secret",
		EmailEnabled:   true,
		SMTPHost:       "smtp.example.com",
		SMTPPort:       587,
		SMTPUsername:   "mailer",
		SMTPPassword:   "real-smtp-pass",
		SMTPUseTLS:     true,
		SMTPTo:         "ops@example.com",
	}); err != nil {
		t.Fatalf("seed notify settings: %v", err)
	}
	if _, err := notifySvc.UpdateSettings(service.NotificationSettings{
		WebhookURL:    "https://evil.example.com/notify",
		WebhookSecret: "********",
	}); err == nil {
		t.Fatal("expected WebhookSecret reuse on changed URL to fail")
	}
	if _, err := notifySvc.UpdateSettings(service.NotificationSettings{
		WebhookURL:    "https://hooks.example.com/notify",
		WebhookSecret: "********",
		SMTPHost:      "smtp.example.com",
		SMTPPort:      587,
		SMTPUsername:  "mailer",
		SMTPPassword:  "********",
		SMTPUseTLS:    false,
	}); err == nil {
		t.Fatal("expected SMTPPassword reuse when disabling TLS to fail")
	}

	// H3: BackupService secret reuse blocked on S3/WebDAV changes
	backupSvc := service.NewBackupService(gdb, t.TempDir())
	if _, err := backupSvc.UpdateSettings(service.BackupSettings{
		S3Endpoint:     "https://s3.example.com",
		S3Bucket:       "mcui",
		S3AccessKey:    "ak",
		S3SecretKey:    "sk-secret",
		WebDAVURL:      "https://dav.example.com/mcui",
		WebDAVUsername: "davuser",
		WebDAVPassword: "dav-password",
	}); err != nil {
		t.Fatalf("seed backup settings: %v", err)
	}
	if _, err := backupSvc.UpdateSettings(service.BackupSettings{
		S3Endpoint:     "https://evil-s3.example.com",
		S3Bucket:       "mcui",
		S3AccessKey:    "ak",
		S3SecretKey:    "********",
		WebDAVURL:      "https://dav.example.com/mcui",
		WebDAVUsername: "davuser",
		WebDAVPassword: "********",
	}); err == nil {
		t.Fatal("expected S3SecretKey reuse on changed endpoint to fail")
	}
	if _, err := backupSvc.UpdateSettings(service.BackupSettings{
		S3Endpoint:     "https://s3.example.com",
		S3Bucket:       "mcui",
		S3AccessKey:    "ak",
		S3SecretKey:    "********",
		WebDAVURL:      "http://evil-dav.example.com/mcui",
		WebDAVUsername: "davuser",
		WebDAVPassword: "********",
	}); err == nil {
		t.Fatal("expected WebDAVPassword reuse on changed URL to fail")
	}
}

func TestPhase1SSRFBlockedByDefaultAndTelegramTokenRedacted(t *testing.T) {
	gdb := openReleaseTestDB(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	// H3: Webhook to loopback blocked by default
	notifySvc := service.NewNotifyService(gdb)
	if _, err := notifySvc.UpdateSettings(service.NotificationSettings{
		WebhookEnabled: true,
		WebhookURL:     srv.URL,
	}); err != nil {
		t.Fatal(err)
	}
	if err := notifySvc.SendTest(context.Background()); err == nil || !strings.Contains(err.Error(), "restricted or private IP") {
		t.Fatalf("expected SSRF block on loopback webhook, got: %v", err)
	}

	// H4: Invalid Telegram bot token rejected & URL errors redacted
	if _, err := notifySvc.UpdateSettings(service.NotificationSettings{
		TelegramEnabled:  true,
		TelegramBotToken: "123456:bad/token?x=1",
		TelegramChatIDs:  "100",
	}); err == nil {
		t.Fatal("expected invalid Telegram bot token format to be rejected")
	}

	backupSvc := service.NewBackupService(gdb, t.TempDir())
	if _, err := backupSvc.UpdateSettings(service.BackupSettings{
		TelegramBotToken: "123456:bad/token",
	}); err == nil {
		t.Fatal("expected invalid Telegram bot token format in BackupService to be rejected")
	}

	secretToken := "987654321:AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPP"
	if _, err := notifySvc.UpdateSettings(service.NotificationSettings{
		TelegramEnabled:  true,
		TelegramBotToken: secretToken,
		TelegramChatIDs:  "100",
	}); err != nil {
		t.Fatal(err)
	}
	// Trigger error by cancelling context immediately so *url.Error includes full endpoint URL
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := notifySvc.SendTest(ctx)
	if err == nil {
		t.Fatal("expected cancelled SendTest to return error")
	}
	if strings.Contains(err.Error(), secretToken) {
		t.Fatalf("Telegram bot token leaked in error: %v", err)
	}
}

func TestPhase1CustomRepoAllowlistAndMasterConfigChecks(t *testing.T) {
	gdb := openReleaseTestDB(t)
	node := model.Node{Name: "p1-node", OS: "linux", Arch: "amd64", Enabled: true}
	if err := gdb.Create(&node).Error; err != nil {
		t.Fatal(err)
	}
	if err := gdb.Create(&model.NodeCore{NodeID: node.ID, CoreType: proto.CoreSingbox, Installed: true, State: proto.CoreStopped}).Error; err != nil {
		t.Fatal(err)
	}

	// H5: Unlisted custom repository must be rejected
	coreSvc := service.NewCoreService(gdb, nil)
	if _, err := coreSvc.InstallOnNode(context.Background(), node.ID, service.InstallNodeCoreInput{
		CoreType:         proto.CoreSingbox,
		Version:          "v1.12.0",
		CustomRepository: "attacker/evil-sing-box",
	}); err == nil || !strings.Contains(err.Error(), "allowlist") {
		t.Fatalf("expected unlisted custom repository to be rejected, got: %v", err)
	}

	// H5: Allowlisted third-party repo still requires explicit CustomSHA256
	t.Setenv("MCUI_ALLOWED_CUSTOM_REPOS", "trusted-org/sing-box-fork")
	if _, err := coreSvc.InstallOnNode(context.Background(), node.ID, service.InstallNodeCoreInput{
		CoreType:         proto.CoreSingbox,
		Version:          "v1.12.0",
		CustomRepository: "trusted-org/sing-box-fork",
	}); err == nil || !strings.Contains(err.Error(), "customSha256") {
		t.Fatalf("expected allowlisted third-party repo without customSha256 to be rejected, got: %v", err)
	}

	// H8: Hysteria2 masquerade file:// and local proxy rejected at Master inbound validation
	ibSvc := service.NewInboundService(gdb, nil)
	for _, badSettings := range []string{
		`{"masquerade":"file:///etc/passwd"}`,
		`{"masquerade":{"type":"file","directory":"/etc"}}`,
		`{"masquerade":{"type":"proxy","url":"http://127.0.0.1:8080"}}`,
	} {
		if _, err := ibSvc.CreateInbound(context.Background(), service.InboundInput{
			NodeID:         node.ID,
			CoreType:       proto.CoreSingbox,
			Protocol:       proto.ProtocolHysteria2,
			Port:           19443,
			Settings:       []byte(badSettings),
			StreamSettings: []byte(`{"network":"udp","security":"tls","tlsSettings":{"selfSigned":true}}`),
		}); err == nil {
			t.Fatalf("expected dangerous masquerade %s to be rejected", badSettings)
		}
	}

	// H8: sing-box rule_set rejects insecure remote URL or unapproved local path
	sbSvc := service.NewSingboxConfigService(gdb, nil)
	for _, badRuleSet := range []string{
		`[{"tag":"r1","type":"remote","url":"http://example.org/r.srs"}]`,
		`[{"tag":"r2","type":"local","path":"/etc/shadow"}]`,
	} {
		if _, err := sbSvc.UpdateNodeConfig(context.Background(), node.ID, service.SingboxConfigInput{
			Endpoints: []byte(`[]`),
			Outbounds: []byte(`[{"type":"direct","tag":"direct"}]`),
			Route:     []byte(`{"final":"direct"}`),
			DNS:       []byte(`{"servers":[]}`),
			RuleSet:   []byte(badRuleSet),
		}); err == nil {
			t.Fatalf("expected dangerous rule_set %s to be rejected", badRuleSet)
		}
	}
}
