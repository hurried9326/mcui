package sub

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/model"
)

const sampleRemote = "trojan://hidden@one.example:443#A\ntrojan://hidden@two.example:443#B"

func feedTransport(text string) remoteRoundTrip {
	return func(*http.Request) (*http.Response, error) { return remoteResponse(text), nil }
}

func feedFixture(t *testing.T) (*Service, model.SubscriptionRemote) {
	t.Helper()
	gdb, err := db.Open(filepath.Join(t.TempDir(), "feeds.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := gdb.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	s := NewService(gdb)
	row := model.SubscriptionRemote{Name: "private", URL: "https://subscription.example/hidden"}
	if err := s.syncRemote(t.Context(), &row, false, feedTransport(sampleRemote)); err != nil {
		t.Fatal(err)
	}
	return s, row
}

func readFeed(t *testing.T, s *Service, id uint) model.SubscriptionRemote {
	t.Helper()
	var row model.SubscriptionRemote
	if err := s.db.First(&row, id).Error; err != nil {
		t.Fatal(err)
	}
	return row
}

func TestRemoteDiffAndPartialProtection(t *testing.T) {
	old, _ := parseRemote([]byte(sampleRemote + "\ntrojan://hidden@duplicate.example:443#A"))
	var parser remoteParser
	incoming, err := parser.parse([]byte("trojan://changed@one.example:443#A\ntrojan://hidden@duplicate.example:443#A\nbad\ntrojan://new@c.example:443#C"), false)
	if err != nil || parser.skipped != 1 {
		t.Fatal("missing invalid URI count")
	}
	merged, diff, err := compareRemote(old, incoming, parser.skipped)
	if err != nil || diff.Added != 1 || diff.Modified != 1 || diff.Removed != 0 || diff.Retained != 1 || len(merged) != 4 || merged[3].Name != "B" {
		t.Fatalf("bad partial merge: %+v %v", diff, err)
	}
	_, diff, err = compareRemote(old, incoming, 0)
	if err != nil || diff.Removed != 1 || diff.Retained != 0 {
		t.Fatal("clean refresh must remove obsolete entries")
	}
	_, diff, err = compareRemote(old, []model.RemoteEntry{old[2], old[0], old[1]}, 0)
	if err != nil || !diff.Reordered || len(diff.Changes) != 0 {
		t.Fatal("order-only change not detected")
	}
	if _, change, err := compareRemote(old[:2], []model.RemoteEntry{old[1]}, 1); err != nil || !change.Reordered || change.Retained != 1 {
		t.Fatal("moving retained entries to the end must report reordering")
	}
	parser = remoteParser{}
	_, err = parser.parse([]byte("proxies: [{name: test, type: trojan, server: example.org, port: 443, password: sample}, {type: unsupported}]"), false)
	if err != nil || parser.skipped != 1 {
		t.Fatal("missing invalid YAML count")
	}
	if _, _, err := compareRemote(make([]model.RemoteEntry, maxRemoteNodes), old, 1); !errors.Is(err, errRemoteLimit) {
		t.Fatal("retention exceeded the limit")
	}
}

func TestRemotePreviewApplyAndRestore(t *testing.T) {
	ctx := t.Context()
	s, feed := feedFixture(t)
	if err := s.ScheduleRemote(ctx, feed.ID, 60, true); err != nil {
		t.Fatal(err)
	}
	calls := 0
	transport := remoteRoundTrip(func(*http.Request) (*http.Response, error) {
		calls++
		if _, err := s.RefreshRemote(ctx, feed.ID); !errors.Is(err, ErrRemoteBusy) {
			t.Fatal("concurrent refresh was not blocked")
		}
		return remoteResponse("trojan://hidden@changed.example:443#A"), nil
	})
	diff, err := s.previewRemote(ctx, feed, false, transport)
	if err != nil || diff.Token == "" || !diff.Guarded || diff.Modified != 1 || diff.Removed != 1 {
		t.Fatalf("bad preview: %v", err)
	}
	data, _ := json.Marshal(diff)
	if strings.Contains(string(data), "hidden") || strings.Contains(string(data), "example") {
		t.Fatal("preview exposed source data")
	}
	if err := s.ApplyRemote(ctx, feed.ID, "wrong", true); !errors.Is(err, ErrRemotePreview) {
		t.Fatal("wrong token accepted")
	}
	if err := s.ApplyRemote(ctx, feed.ID, diff.Token, false); !errors.Is(err, ErrRemoteGuard) {
		t.Fatal("unconfirmed drop applied")
	}
	if readFeed(t, s, feed.ID).UpdatedAt != feed.UpdatedAt {
		t.Fatal("preview wrote live feed")
	}
	if err := s.ApplyRemote(ctx, feed.ID, diff.Token, true); err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyRemote(ctx, feed.ID, diff.Token, true); !errors.Is(err, ErrRemotePreview) {
		t.Fatal("replayed token")
	}
	current := readFeed(t, s, feed.ID)
	if calls != 1 || current.Count != 1 || current.UpdatedAt <= feed.UpdatedAt || current.RefreshMinutes != 60 {
		t.Fatal("unexpected refetch or snapshot")
	}
	history, err := s.RemoteHistory(ctx, feed.ID)
	if err != nil || len(history) != 1 || history[0].Count != 2 || len(history[0].Entries) != 0 {
		t.Fatal("missing or unsafe history")
	}
	if err := s.RestoreRemote(ctx, feed.ID, history[0].ID, feed.UpdatedAt); !errors.Is(err, ErrRemoteChanged) {
		t.Fatal("stale restore accepted")
	}
	if err := s.RestoreRemote(ctx, feed.ID, history[0].ID, current.UpdatedAt); err != nil {
		t.Fatal(err)
	}
	restored := readFeed(t, s, feed.ID)
	if restored.Count != 2 || restored.NextRefreshAt != 0 || restored.RefreshMinutes != 0 || restored.LastResult != "rollback" {
		t.Fatal("did not restore and pause")
	}
	for i := 0; i < 7; i++ {
		if err := s.syncRemote(ctx, &feed, true, feedTransport(strings.ReplaceAll(sampleRemote, "hidden", fmt.Sprint(i)))); err != nil {
			t.Fatal(err)
		}
	}
	if history, err := s.RemoteHistory(ctx, feed.ID); err != nil || len(history) != 5 || history[0].ID <= history[4].ID {
		t.Fatal("history not bounded or ordered")
	}
	edit := model.SubscriptionRemote{ID: feed.ID, Name: "other", URL: "https://other.example/feed"}
	if err := s.syncRemote(ctx, &edit, false, feedTransport(sampleRemote+"\nbad")); err == nil {
		t.Fatal("partial edit mixed two feeds")
	}
	if err := s.syncRemote(ctx, &edit, false, feedTransport(sampleRemote)); err != nil {
		t.Fatal(err)
	}
	if rows, err := s.RemoteHistory(ctx, feed.ID); err != nil || len(rows) != 0 {
		t.Fatal("source change did not clear history")
	}
}

func TestRemoteExpiredAndStalePreview(t *testing.T) {
	s, feed := feedFixture(t)
	ctx := t.Context()
	diff, err := s.previewRemote(ctx, feed, false, feedTransport(sampleRemote))
	if err != nil {
		t.Fatal(err)
	}
	s.remoteJobs.pending[feed.ID].expires = time.Now().Add(-time.Second)
	if err := s.ApplyRemote(ctx, feed.ID, diff.Token, false); !errors.Is(err, ErrRemotePreview) {
		t.Fatal("expired preview applied")
	}
	diff, err = s.previewRemote(ctx, feed, false, feedTransport(sampleRemote))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.syncRemote(ctx, &feed, true, feedTransport(sampleRemote)); err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyRemote(ctx, feed.ID, diff.Token, false); !errors.Is(err, ErrRemoteChanged) {
		t.Fatal("stale preview applied")
	}
	if history, err := s.RemoteHistory(ctx, feed.ID); err != nil || len(history) != 0 {
		t.Fatal("unchanged refresh used a history slot")
	}
}

func TestScheduledRemoteRefresh(t *testing.T) {
	s, feed := feedFixture(t)
	ctx := t.Context()
	for _, n := range []int{-1, 1, 14, 10081} {
		if s.ScheduleRemote(ctx, feed.ID, n, false) == nil {
			t.Fatal("invalid interval accepted")
		}
	}
	if err := s.ScheduleRemote(ctx, feed.ID, 15, true); err != nil {
		t.Fatal(err)
	}
	notifications := 0
	s.SetRemoteNotifier(func(kind, title, text string) {
		if kind != "remote_refresh" || strings.Contains(title+text, "hidden") {
			t.Fatal("unsafe notification")
		}
		notifications++
	})
	run := func(body string) model.SubscriptionRemote {
		t.Helper()
		if err := s.db.Model(&feed).Update("next_refresh_at", 1).Error; err != nil {
			t.Fatal(err)
		}
		if err := s.refreshDue(ctx, feedTransport(body)); err != nil {
			t.Fatal(err)
		}
		return readFeed(t, s, feed.ID)
	}
	if row := run("trojan://p@x.example:443#X"); row.LastResult != "guarded" || row.Count != 2 || row.UpdatedAt != feed.UpdatedAt {
		t.Fatal("automatic drop was not blocked")
	}
	for i := 2; i <= 4; i++ {
		if i == 3 {
			if err := s.syncRemote(ctx, &feed, true, feedTransport("bad")); !errors.Is(err, errRemoteData) || notifications != 1 {
				t.Fatal("manual failure swallowed the third-failure alert")
			}
			continue
		}
		row := run("bad")
		if row.Failures != i || row.NextRefreshAt <= time.Now().UnixMilli() || row.Count != 2 || row.LastResult != "invalid" {
			t.Fatal("failed update did not keep and reschedule")
		}
	}
	if notifications != 1 {
		t.Fatal("expected exactly one threshold alert")
	}
	row := run("trojan://rotated@one.example:443#A\nmalformed")
	if row.Failures != 0 || row.LastResult != "partial" || row.Skipped != 1 || row.Retained != 1 || row.Entries[1].Link != feed.Entries[1].Link || row.Entries[0].Link == feed.Entries[0].Link {
		t.Fatal("partial schedule merge failed")
	}
	if err := s.ScheduleRemote(ctx, feed.ID, 0, false); err != nil {
		t.Fatal(err)
	}
	if err := s.refreshDue(ctx, remoteRoundTrip(func(*http.Request) (*http.Response, error) { t.Fatal("paused feed fetched"); return nil, nil })); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteRemote(ctx, feed.ID); err != nil {
		t.Fatal(err)
	}
	if rows, err := s.RemoteHistory(ctx, feed.ID); err != nil || len(rows) != 0 {
		t.Fatal("orphaned history")
	}
}

func TestRemoteDamagedSnapshotDoesNotStarveQueue(t *testing.T) {
	s, feed := feedFixture(t)
	for i := range 32 {
		if err := s.db.Exec(`INSERT INTO subscription_remotes(name,url,entries,count,updated_at,refresh_minutes,next_refresh_at) VALUES(?,?,'broken',1,1,15,1)`, fmt.Sprint(i), feed.URL).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := s.db.Model(&feed).Updates(map[string]any{"refresh_minutes": 15, "next_refresh_at": 2}).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := s.refreshDue(t.Context(), feedTransport(sampleRemote)); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := s.ListRemotes(t.Context())
	if err != nil || len(rows) != 33 || rows[0].UpdatedAt <= feed.UpdatedAt || rows[1].LastResult != "storage_failed" || rows[1].Failures != 1 {
		t.Fatalf("broken entries blocked queue or were not backed off: %v", err)
	}
}

func TestRemoteClashRequiresCredentials(t *testing.T) {
	for _, item := range []string{
		"http", "socks5", "hysteria", "http, username: user, password: sample", "hysteria, auth-str: sample",
	} {
		if _, err := parseRemote([]byte("proxies: [{name: example, server: example.org, port: 443, type: " + item + "}]")); err != nil {
			t.Errorf("valid credentials rejected for %s: %v", item, err)
		}
	}
	for _, item := range []string{
		"trojan", "trojan, password: [bad]", "vless", "vless, uuid: abc, encryption: [bad]", "vmess", "ss, cipher: aes-128-gcm", "tuic, uuid: abc",
		"anytls", "hysteria2", "mieru, username: example", "http, username: [bad], password: [bad]",
		"socks5, password: null", "hysteria, auth-str: [bad]",
	} {
		if _, err := parseRemote([]byte("proxies: [{name: example, server: example.org, port: 443, type: " + item + "}]")); err == nil {
			t.Errorf("missing credentials accepted for %s", item)
		}
	}
}
