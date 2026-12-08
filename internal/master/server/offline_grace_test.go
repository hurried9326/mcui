package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hurried9326/mcui/internal/master/db"
	"github.com/hurried9326/mcui/internal/master/hub"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/service"
	"github.com/hurried9326/mcui/internal/master/tunnel"
	"gorm.io/gorm"
)

type capturedAlert struct {
	Event string `json:"event"`
	Title string `json:"title"`
	Body  string `json:"body"`
}

func setupOfflineGraceTestServer(t *testing.T, graceSec int) (*Server, *gorm.DB, uint, *[]capturedAlert, *sync.Mutex) {
	t.Helper()
	t.Setenv("MCUI_ALLOW_PRIVATE_INTEGRATIONS", "1")
	t.Setenv("MCUI_ADMIN_USER", "admin")
	t.Setenv("MCUI_ADMIN_PASS", "admin123")

	var mu sync.Mutex
	var alerts []capturedAlert
	wh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var item capturedAlert
		if err := json.NewDecoder(r.Body).Decode(&item); err == nil {
			mu.Lock()
			alerts = append(alerts, item)
			mu.Unlock()
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(wh.Close)

	dir := t.TempDir()
	gdb, err := db.Open(filepath.Join(dir, "master.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := gdb.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	srv, err := New(gdb, tunnel.NewManager(), hub.New(), Config{
		BinDir:  dir,
		DataDir: dir,
	})
	if err != nil {
		t.Fatalf("New server: %v", err)
	}
	t.Cleanup(srv.clearAllOfflineTimers)

	if _, err := srv.notifySvc.UpdateSettings(service.NotificationSettings{
		WebhookEnabled:      true,
		WebhookURL:          wh.URL,
		OnNodeOffline:       true,
		NodeOfflineGraceSec: graceSec,
	}); err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}

	node := model.Node{
		Name:        "edge-node-1",
		PublicHost:  "203.0.113.10",
		EnrollToken: "tok-edge-1",
	}
	if err := gdb.Create(&node).Error; err != nil {
		t.Fatalf("create node: %v", err)
	}

	return srv, gdb, node.ID, &alerts, &mu
}

func waitForAlerts(t *testing.T, mu *sync.Mutex, alerts *[]capturedAlert, want int, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(*alerts)
		mu.Unlock()
		if n >= want {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	t.Fatalf("timed out waiting for %d alerts, got %d: %+v", want, len(*alerts), *alerts)
}

func TestNodeOfflineGracePeriodSuppressesTransientDisconnect(t *testing.T) {
	srv, _, nodeID, alerts, mu := setupOfflineGraceTestServer(t, 1)

	// Simulate brief disconnect followed by reconnect within the grace period.
	srv.scheduleNodeOfflineAlert(nodeID, "edge-node-1", 250*time.Millisecond)
	time.Sleep(60 * time.Millisecond)
	srv.handleTunnelConnected(nodeID)

	// Wait past the original grace period; neither offline nor online alert should fire.
	time.Sleep(320 * time.Millisecond)

	mu.Lock()
	defer mu.Unlock()
	if len(*alerts) != 0 {
		t.Fatalf("expected 0 alerts for transient disconnect, got %d: %+v", len(*alerts), *alerts)
	}
}

func TestNodeOfflineGracePeriodFiresAfterCooldownAndRecovery(t *testing.T) {
	srv, _, nodeID, alerts, mu := setupOfflineGraceTestServer(t, 1)

	srv.scheduleNodeOfflineAlert(nodeID, "edge-node-1", 120*time.Millisecond)
	waitForAlerts(t, mu, alerts, 1, 2*time.Second)

	mu.Lock()
	first := (*alerts)[0]
	mu.Unlock()
	if first.Event != "node_offline" || !strings.Contains(first.Title, "节点离线告警") {
		t.Fatalf("unexpected first alert: %+v", first)
	}

	// Now reconnect; recovery alert should fire because offline alert was already sent.
	srv.handleTunnelConnected(nodeID)
	waitForAlerts(t, mu, alerts, 2, 2*time.Second)

	mu.Lock()
	second := (*alerts)[1]
	mu.Unlock()
	if second.Event != "node_offline" || !strings.Contains(second.Title, "节点恢复上线") {
		t.Fatalf("unexpected second alert: %+v", second)
	}
}

func TestNodeOfflineGracePeriodZeroDispatchesImmediately(t *testing.T) {
	srv, _, nodeID, alerts, mu := setupOfflineGraceTestServer(t, 0)

	srv.handleTunnelClosed(nodeID)
	waitForAlerts(t, mu, alerts, 1, 2*time.Second)

	mu.Lock()
	first := (*alerts)[0]
	mu.Unlock()
	if !strings.Contains(first.Title, "节点离线告警") {
		t.Fatalf("unexpected alert for 0s grace: %+v", first)
	}
}

func TestNodeOfflineGracePeriodCancelsOnNodeDelete(t *testing.T) {
	srv, gdb, nodeID, alerts, mu := setupOfflineGraceTestServer(t, 1)

	srv.scheduleNodeOfflineAlert(nodeID, "edge-node-1", 120*time.Millisecond)
	if err := gdb.Delete(&model.Node{}, nodeID).Error; err != nil {
		t.Fatalf("delete node: %v", err)
	}
	srv.clearNodeOfflineState(nodeID)

	time.Sleep(240 * time.Millisecond)

	mu.Lock()
	defer mu.Unlock()
	if len(*alerts) != 0 {
		t.Fatalf("expected 0 alerts after node deletion, got %d: %+v", len(*alerts), *alerts)
	}
}

func TestNodeOfflineGracePeriodConcurrentFlapping(t *testing.T) {
	srv, _, nodeID, _, _ := setupOfflineGraceTestServer(t, 1)

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				if (idx+j)%2 == 0 {
					srv.scheduleNodeOfflineAlert(nodeID, "edge-node-1", 30*time.Millisecond)
				} else {
					srv.handleTunnelConnected(nodeID)
				}
				time.Sleep(2 * time.Millisecond)
			}
		}(i)
	}
	wg.Wait()
	srv.clearAllOfflineTimers()
}
