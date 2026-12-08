package service

import (
	"bufio"
	"bytes"
	"context"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/model"
)

func TestPhase3TelegramBotSenderAuthAndAudit(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin")
	gdb, err := db.Open(filepath.Join(t.TempDir(), "tg.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })

	notifySvc := NewNotifyService(gdb)
	auditSvc := NewAuditService(gdb)
	nodeSvc := NewNodeService(gdb, nil, nil)
	coreSvc := NewCoreService(gdb, nil)
	clientSvc := NewClientService(gdb, nil)

	// Group chat without allowed user IDs must reject all group messages.
	_, err = notifySvc.UpdateSettings(NotificationSettings{
		TelegramBotToken: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
		TelegramChatIDs:  "-1001234567890, 111222",
		TelegramBotOps:   true,
	})
	if err != nil {
		t.Fatal(err)
	}
	enabled, _, chats, users := notifySvc.GetTelegramBotConfig()
	if !enabled || !chats[-1001234567890] || len(users) != 0 {
		t.Fatalf("unexpected bot config: enabled=%v chats=%v users=%v", enabled, chats, users)
	}

	bot := NewTelegramBotService(notifySvc, nodeSvc, coreSvc, clientSvc, nil, nil)
	bot.SetAuditService(auditSvc)

	groupMsg := &tgMessage{From: &tgUser{ID: 999888, Username: "attacker"}, Text: "/status"}
	groupMsg.Chat.ID = -1001234567890
	groupMsg.Chat.Type = "supergroup"
	if bot.isAuthorizedMessage(groupMsg, chats, users) {
		t.Fatal("group message must be rejected when telegramAllowedUserIds is empty")
	}

	// Private chat from allowlisted user ID remains allowed.
	privMsg := &tgMessage{From: &tgUser{ID: 111222, Username: "ops"}, Text: "/status"}
	privMsg.Chat.ID = 111222
	privMsg.Chat.Type = "private"
	if !bot.isAuthorizedMessage(privMsg, chats, users) {
		t.Fatal("private chat from allowlisted chat ID should be allowed")
	}

	// Configure explicit allowed user IDs: allowlisted sender in group is permitted, others rejected.
	_, err = notifySvc.UpdateSettings(NotificationSettings{
		TelegramBotToken:       "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
		TelegramChatIDs:        "-1001234567890",
		TelegramAllowedUserIDs: "777888",
		TelegramBotOps:         true,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, _, chats, users = notifySvc.GetTelegramBotConfig()
	if bot.isAuthorizedMessage(groupMsg, chats, users) {
		t.Fatal("non-allowlisted sender in group must be rejected")
	}
	groupMsg.From = &tgUser{ID: 777888, Username: "admin_tg"}
	if !bot.isAuthorizedMessage(groupMsg, chats, users) {
		t.Fatal("allowlisted sender in allowlisted group should be authorized")
	}

	// Command execution records audit logs.
	_ = bot.handleAuthorizedCommand(context.Background(), &tgMessage{
		From: &tgUser{ID: 777888, Username: "admin_tg"},
		Text: "/restart 999 xray",
	})
	logs, total, err := auditSvc.List(20, 0, "tgbot.restart")
	if err != nil || total == 0 || len(logs) == 0 {
		t.Fatalf("expected tgbot.restart audit log, got total=%d err=%v", total, err)
	}
}

func TestPhase3TOTPAntiReplayEpochRecoveryAndReset(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin123")
	gdb, err := db.Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB, _ := gdb.DB(); _ = sqlDB.Close() })

	authSvc, err := NewAuthService(gdb)
	if err != nil {
		t.Fatal(err)
	}

	preTok, u, err := authSvc.Login("admin", "admin123")
	if err != nil {
		t.Fatalf("initial login failed: %v", err)
	}
	secret, _, err := authSvc.BeginTOTPSetup(u.ID)
	if err != nil {
		t.Fatal(err)
	}

	step, code, err := currentTOTPForTest(secret)
	if err != nil {
		t.Fatal(err)
	}
	_ = step
	recoveryCodes, err := authSvc.EnableTOTP(u.ID, "admin123", secret, code)
	if err != nil {
		t.Fatalf("EnableTOTP failed: %v", err)
	}
	if len(recoveryCodes) != totpRecoveryCnt {
		t.Fatalf("expected %d recovery codes, got %d", totpRecoveryCnt, len(recoveryCodes))
	}

	// Pre-2FA session must be revoked by incremented SessionEpoch.
	if _, err := authSvc.VerifySession(preTok); err == nil {
		t.Fatal("pre-2FA session token should be revoked after enabling TOTP")
	}

	// Replaying the same TOTP code used during EnableTOTP must be rejected.
	if _, _, err := authSvc.LoginWithTOTP("admin", "admin123", code); err == nil {
		t.Fatal("replayed TOTP code in same step window must be rejected")
	}

	// Using a one-time recovery code succeeds once and cannot be reused.
	tok, _, err := authSvc.LoginWithTOTP("admin", "admin123", recoveryCodes[0])
	if err != nil || tok == "" {
		t.Fatalf("login with recovery code failed: %v", err)
	}
	if _, _, err := authSvc.LoginWithTOTP("admin", "admin123", recoveryCodes[0]); err == nil {
		t.Fatal("reused recovery code must be rejected")
	}

	// Disable TOTP using another recovery code and verify old session is revoked.
	if err := authSvc.DisableTOTP(u.ID, "admin123", recoveryCodes[1]); err != nil {
		t.Fatalf("DisableTOTP with recovery code failed: %v", err)
	}
	if _, err := authSvc.VerifySession(tok); err == nil {
		t.Fatal("session token should be revoked after disabling TOTP")
	}

	// Re-enable and verify CLI EmergencyResetTOTP disables 2FA and revokes sessions.
	_, code2, err := currentTOTPForTest(secret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := authSvc.EnableTOTP(u.ID, "admin123", secret, code2); err != nil {
		t.Fatalf("re-enable TOTP failed: %v", err)
	}
	tok2, err := authSvc.IssueSessionForUser(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := EmergencyResetTOTP(gdb, "admin"); err != nil {
		t.Fatalf("EmergencyResetTOTP failed: %v", err)
	}
	if _, err := authSvc.VerifySession(tok2); err == nil {
		t.Fatal("session should be revoked after EmergencyResetTOTP")
	}
	if _, _, err := authSvc.Login("admin", "admin123"); err != nil {
		t.Fatalf("password-only login should work after EmergencyResetTOTP: %v", err)
	}
}

func currentTOTPForTest(secret string) (int64, string, error) {
	now := time.Now().UTC()
	step := now.Unix() / totpPeriod
	normSecret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	_, ok := VerifyTOTPCodeStep(normSecret, "000000", now)
	_ = ok
	// Compute exact code for current step using package-local helpers.
	key, err := decodeBase32ForTest(normSecret)
	if err != nil {
		return 0, "", err
	}
	return step, computeTOTP(key, uint64(step)), nil
}

func decodeBase32ForTest(s string) ([]byte, error) {
	const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
	var bits uint64
	var bitCount uint
	var out []byte
	for _, r := range s {
		idx := strings.IndexRune(alpha, r)
		if idx < 0 {
			continue
		}
		bits = (bits << 5) | uint64(idx)
		bitCount += 5
		if bitCount >= 8 {
			bitCount -= 8
			out = append(out, byte((bits>>bitCount)&0xff))
		}
	}
	return out, nil
}

func TestPhase3LDAPSearchEnforcesMaxEntries(t *testing.T) {
	c1, c2 := net.Pipe()
	defer c1.Close()
	defer c2.Close()

	// Write ldapMaxEntries+1 minimal SearchResultEntry responses on server side.
	go func() {
		// Consume SearchRequest
		_, _, _ = berReadTLV(c2)
		entryBody := concatBytes(
			berEncodeOctetString([]byte("cn=u,dc=example,dc=com")),
			berEncodeTLV(0x30, nil),
		)
		msg := berEncodeSequence(
			berEncodeInt(1),
			berEncodeTLV(0x64, entryBody),
		)
		var batch bytes.Buffer
		for i := 0; i < ldapMaxEntries+1; i++ {
			batch.Write(msg)
		}
		_, _ = c2.Write(batch.Bytes())
	}()

	lc := &ldapConn{conn: c1, r: bufio.NewReader(c1)}
	_, err := lc.Search("dc=example,dc=com", "(objectClass=person)", []string{"mail"}, 0)
	if err == nil || !strings.Contains(err.Error(), "maximum entry limit") {
		t.Fatalf("expected maximum entry limit error, got: %v", err)
	}
}
