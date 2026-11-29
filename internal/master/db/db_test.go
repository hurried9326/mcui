package db

import (
	"bytes"
	"log/slog"
	"path/filepath"
	"regexp"
	"testing"

	"github.com/hurried9326/mcui/internal/master/model"
	"golang.org/x/crypto/bcrypt"
)

func TestInitialCredentialsAndReopen(t *testing.T) {
	t.Setenv("MCUI_ADMIN_USER", "")
	t.Setenv("MCUI_ADMIN_PASS", "")
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	path := filepath.Join(t.TempDir(), "master.db")
	database, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	var user model.User
	if err := database.First(&user).Error; err != nil {
		t.Fatal(err)
	}
	match := regexp.MustCompile(`username=([^ ]+) password=([^\s]+)`).FindStringSubmatch(logs.String())
	if len(match) != 3 || match[1] != user.Username || len(match[1]) != 8 || len(match[2]) != 12 {
		t.Fatalf("unexpected initial credentials log: %q", logs.String())
	}
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(match[2])); err != nil {
		t.Fatal(err)
	}
	logs.Reset()
	t.Setenv("MCUI_ADMIN_USER", "replacement")
	t.Setenv("MCUI_ADMIN_PASS", "replacement")
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	reopenedSQL, err := reopened.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer reopenedSQL.Close()
	var existing model.User
	if err := reopened.First(&existing).Error; err != nil {
		t.Fatal(err)
	}
	if existing.Username != user.Username || existing.PasswordHash != user.PasswordHash || logs.Len() != 0 {
		t.Fatal("reopening changed or logged existing credentials")
	}
}

func TestOpenMigratesLegacyNodeTokenIndex(t *testing.T) {
	path := filepath.Join(t.TempDir(), "master.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("open initial database: %v", err)
	}
	if err := database.Exec(`DROP INDEX IF EXISTS idx_nodes_node_token_hash_nonempty`).Error; err != nil {
		t.Fatalf("drop partial index: %v", err)
	}
	if err := database.Exec(`CREATE UNIQUE INDEX idx_nodes_node_token_hash ON nodes (node_token_hash)`).Error; err != nil {
		t.Fatalf("create legacy unique index: %v", err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatalf("get initial SQL database: %v", err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close initial database: %v", err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen database with legacy index: %v", err)
	}
	reopenedSQL, err := reopened.DB()
	if err != nil {
		t.Fatalf("get reopened SQL database: %v", err)
	}
	defer reopenedSQL.Close()
	for _, name := range []string{"pending-a", "pending-b"} {
		if err := reopened.Create(&model.Node{Name: name, Enabled: true}).Error; err != nil {
			t.Fatalf("create pending node %q after migration: %v", name, err)
		}
	}
	if err := reopened.Model(&model.Node{}).Where("name = ?", "pending-a").Update("node_token_hash", "same-issued-hash").Error; err != nil {
		t.Fatalf("set first issued token hash: %v", err)
	}
	if err := reopened.Model(&model.Node{}).Where("name = ?", "pending-b").Update("node_token_hash", "same-issued-hash").Error; err == nil {
		t.Fatal("migration allowed duplicate issued node token hashes")
	}
}
