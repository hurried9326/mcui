package service

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"strings"
	"testing"
)

func TestPhase2BuildACMEOrderOptionsShortlivedForIP(t *testing.T) {
	if opts := buildACMEOrderOptions(nil); len(opts) != 0 {
		t.Fatalf("expected no order options for DNS-only order, got %d", len(opts))
	}
	opts := buildACMEOrderOptions([]net.IP{net.ParseIP("203.0.113.10")})
	if len(opts) != 1 {
		t.Fatalf("expected shortlived order option for IP cert, got %d", len(opts))
	}
}

func TestPhase2LDAPAndBackupPreserveBlankSecretsUnlessCleared(t *testing.T) {
	gdb, dataDir := openTestDB(t)

	// F4: LDAP blank BindPassword preserves existing password unless ClearBindPassword=true.
	ldapSvc := NewLDAPService(gdb, NewClientService(gdb, nil), nil)
	if _, err := ldapSvc.UpdateSettings(LDAPSettings{
		Enabled:      true,
		Host:         "ldap.example.com",
		Port:         636,
		UseTLS:       true,
		BindDN:       "cn=admin,dc=example,dc=com",
		BindPassword: "ldap-real-secret",
		BaseDN:       "dc=example,dc=com",
	}); err != nil {
		t.Fatalf("seed ldap: %v", err)
	}
	if _, err := ldapSvc.UpdateSettings(LDAPSettings{
		Enabled:      true,
		Host:         "ldap.example.com",
		Port:         636,
		UseTLS:       true,
		BindDN:       "cn=admin,dc=example,dc=com",
		BindPassword: "",
		BaseDN:       "dc=example,dc=com",
	}); err != nil {
		t.Fatalf("update ldap with blank password: %v", err)
	}
	rawLDAP, err := ldapSvc.loadRawSettings()
	if err != nil {
		t.Fatal(err)
	}
	if rawLDAP.BindPassword != "ldap-real-secret" {
		t.Fatalf("expected blank BindPassword to preserve existing secret, got %q", rawLDAP.BindPassword)
	}

	// Changing host with blank password must still be blocked against credential exfiltration.
	if _, err := ldapSvc.UpdateSettings(LDAPSettings{
		Host:         "evil.example.com",
		Port:         636,
		UseTLS:       true,
		BindDN:       "cn=admin,dc=example,dc=com",
		BindPassword: "",
		BaseDN:       "dc=example,dc=com",
	}); err == nil {
		t.Fatal("expected changing LDAP host with blank password to be blocked")
	}

	// Explicit clear allows changing host without old password.
	if _, err := ldapSvc.UpdateSettings(LDAPSettings{
		Host:              "new.example.com",
		Port:              636,
		UseTLS:            true,
		BindDN:            "cn=admin,dc=example,dc=com",
		ClearBindPassword: true,
		BaseDN:            "dc=example,dc=com",
	}); err != nil {
		t.Fatalf("explicit clearBindPassword failed: %v", err)
	}
	rawLDAP, _ = ldapSvc.loadRawSettings()
	if rawLDAP.BindPassword != "" {
		t.Fatalf("expected cleared BindPassword, got %q", rawLDAP.BindPassword)
	}

	// F4: Backup target switch preserves non-active target secrets unless Clear* is set.
	backupSvc := NewBackupService(gdb, dataDir)
	if _, err := backupSvc.UpdateSettings(BackupSettings{
		Enabled:           true,
		Schedule:          "daily",
		Target:            "s3",
		EncryptPassphrase: "enc-pass",
		S3Endpoint:        "https://s3.example.com",
		S3Bucket:          "mcui",
		S3AccessKey:       "ak",
		S3SecretKey:       "sk-secret",
		WebDAVURL:         "https://dav.example.com/mcui",
		WebDAVUsername:    "davuser",
		WebDAVPassword:    "dav-secret",
		TelegramBotToken:  "123456:AABBCCDDEEFFGGHH",
		TelegramChatID:    "100",
	}); err != nil {
		t.Fatalf("seed backup: %v", err)
	}
	// Simulate saving while only webdav fields are active/populated.
	if _, err := backupSvc.UpdateSettings(BackupSettings{
		Enabled:        true,
		Schedule:       "daily",
		Target:         "webdav",
		WebDAVURL:      "https://dav.example.com/mcui",
		WebDAVUsername: "davuser",
	}); err != nil {
		t.Fatalf("update backup target to webdav: %v", err)
	}
	rawBak, err := backupSvc.loadRawSettings()
	if err != nil {
		t.Fatal(err)
	}
	if rawBak.EncryptPassphrase != "enc-pass" || rawBak.S3SecretKey != "sk-secret" || rawBak.WebDAVPassword != "dav-secret" || rawBak.TelegramBotToken != "123456:AABBCCDDEEFFGGHH" {
		t.Fatalf("backup secrets were wiped on target switch: %+v", rawBak)
	}
	if _, err := backupSvc.UpdateSettings(BackupSettings{
		Enabled:           true,
		Schedule:          "daily",
		Target:            "webdav",
		ClearS3SecretKey:  true,
		WebDAVURL:         "https://dav.example.com/mcui",
		WebDAVUsername:    "davuser",
		WebDAVPassword:    "********",
		S3Endpoint:        "https://s3.example.com",
		S3Bucket:          "mcui",
		S3AccessKey:       "ak",
		EncryptPassphrase: "********",
		TelegramBotToken:  "********",
		TelegramChatID:    "100",
	}); err != nil {
		t.Fatalf("explicit ClearS3SecretKey failed: %v", err)
	}
	rawBak, _ = backupSvc.loadRawSettings()
	if rawBak.S3SecretKey != "" || rawBak.WebDAVPassword != "dav-secret" {
		t.Fatalf("unexpected secret state after ClearS3SecretKey: %+v", rawBak)
	}
}

func TestPhase2SMTPUseTLSEnforcedInSendEmail(t *testing.T) {
	t.Setenv("MCUI_ALLOW_PRIVATE_INTEGRATIONS", "1")
	gdb, _ := openTestDB(t)
	notifySvc := NewNotifyService(gdb)

	// Start a minimal plain-SMTP server without STARTTLS support.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	done := make(chan error, 1)
	go func() {
		for {
			conn, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				rw := bufio.NewReadWriter(bufio.NewReader(c), bufio.NewWriter(c))
				_, _ = rw.WriteString("220 localhost ESMTP test\r\n")
				_ = rw.Flush()
				inData := false
				for {
					line, rerr := rw.ReadString('\n')
					if rerr != nil {
						return
					}
					if inData {
						if strings.TrimSpace(line) == "." {
							inData = false
							_, _ = rw.WriteString("250 OK\r\n")
							_ = rw.Flush()
						}
						continue
					}
					upper := strings.ToUpper(strings.TrimSpace(line))
					switch {
					case strings.HasPrefix(upper, "EHLO"), strings.HasPrefix(upper, "HELO"):
						_, _ = rw.WriteString("250-localhost\r\n250 OK\r\n")
					case strings.HasPrefix(upper, "MAIL FROM"), strings.HasPrefix(upper, "RCPT TO"):
						_, _ = rw.WriteString("250 OK\r\n")
					case upper == "DATA":
						inData = true
						_, _ = rw.WriteString("354 End data with <CR><LF>.<CR><LF>\r\n")
					case upper == "QUIT":
						_, _ = rw.WriteString("221 Bye\r\n")
						_ = rw.Flush()
						return
					default:
						_, _ = rw.WriteString("502 Command not implemented\r\n")
					}
					_ = rw.Flush()
				}
			}(conn)
		}
	}()
	_ = done

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	var port int
	_, _ = fmt.Sscanf(portStr, "%d", &port)

	// With SMTPUseTLS=true on a server without STARTTLS, sendEmail must fail instead of downgrading.
	err = notifySvc.sendEmail(context.Background(), NotificationSettings{
		SMTPHost:   host,
		SMTPPort:   port,
		SMTPFrom:   "from@example.com",
		SMTPTo:     "to@example.com",
		SMTPUseTLS: true,
	}, "Test", "Body")
	if err == nil || !strings.Contains(err.Error(), "STARTTLS") {
		t.Fatalf("expected STARTTLS enforcement error when SMTPUseTLS=true, got: %v", err)
	}

	// With SMTPUseTLS=false, plain SMTP succeeds.
	err = notifySvc.sendEmail(context.Background(), NotificationSettings{
		SMTPHost:   host,
		SMTPPort:   port,
		SMTPFrom:   "from@example.com",
		SMTPTo:     "to@example.com",
		SMTPUseTLS: false,
	}, "Test", "Body")
	if err != nil {
		t.Fatalf("expected plain SMTP to succeed when SMTPUseTLS=false, got: %v", err)
	}
}
