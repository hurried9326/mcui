package sysinfo

import (
	"context"
	"math"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
)

func TestCPUReportsUseStableIntervalsAndSmoothChanges(t *testing.T) {
	c := NewCollector()
	start := time.Unix(100, 0)
	if !c.shouldSampleCPU(start) {
		t.Fatal("first sample must establish a baseline")
	}
	if got := c.updateCPU(cpu.TimesStat{User: 10, Idle: 90}, start); got != 0 {
		t.Fatalf("baseline = %v, want 0", got)
	}
	if c.shouldSampleCPU(start.Add(time.Second)) {
		t.Fatal("immediate report must not replace the CPU baseline")
	}
	if !c.shouldSampleCPU(start.Add(4 * time.Second)) {
		t.Fatal("periodic report must take a sample")
	}
	if got := c.updateCPU(cpu.TimesStat{User: 20, Idle: 180}, start.Add(4*time.Second)); got != 10 {
		t.Fatalf("first measurement = %v, want 10", got)
	}
	got := c.updateCPU(cpu.TimesStat{User: 110, Idle: 190}, start.Add(8*time.Second))
	want := 10 + (1-math.Exp(-4.0/12))*80
	if math.Abs(got-want) > 1e-9 {
		t.Fatalf("smoothed measurement = %v, want %v", got, want)
	}
	if got := c.updateCPU(cpu.TimesStat{User: 1, Idle: 1}, start.Add(12*time.Second)); math.Abs(got-want) > 1e-9 {
		t.Fatalf("counter reset changed measurement to %v, want %v", got, want)
	}
	got = c.updateCPU(cpu.TimesStat{User: 1, Idle: 101}, start.Add(16*time.Second))
	if got >= want || got <= 0 {
		t.Fatalf("measurement after counter reset = %v, want between 0 and %v", got, want)
	}
}

func TestPhase2PublicIPProbeNonBlockingBackoffAndValidation(t *testing.T) {
	if got := parsePublicIP("<html>bad</html>", false); got != "" {
		t.Fatalf("expected invalid HTML IP to be rejected, got %q", got)
	}
	if got := parsePublicIP("2001:db8::1", false); got != "" {
		t.Fatalf("expected IPv6 rejected for IPv4 probe, got %q", got)
	}
	if got := parsePublicIP("203.0.113.10", true); got != "" {
		t.Fatalf("expected IPv4 rejected for IPv6 probe, got %q", got)
	}
	if got := parsePublicIP(" 203.0.113.10 ", false); got != "203.0.113.10" {
		t.Fatalf("unexpected IPv4 parse: %q", got)
	}

	var calls atomic.Int32
	blockCh := make(chan struct{})
	c := NewCollector()
	c.ipProbeFn = func(ctx context.Context, endpoint string) string {
		calls.Add(1)
		select {
		case <-blockCh:
		case <-ctx.Done():
		}
		return ""
	}

	start := time.Now()
	v4, v6 := c.resolvePublicIPs(context.Background())
	if elapsed := time.Since(start); elapsed > 150*time.Millisecond {
		t.Fatalf("resolvePublicIPs blocked for %v; expected non-blocking", elapsed)
	}
	if v4 != "" || v6 != "" {
		t.Fatalf("unexpected initial IPs: %q %q", v4, v6)
	}

	close(blockCh)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		refreshing := c.ipRefreshing
		fails := c.ipFailCount
		c.mu.Unlock()
		if !refreshing && fails > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	prevCalls := calls.Load()
	_, _ = c.resolvePublicIPs(context.Background())
	time.Sleep(20 * time.Millisecond)
	if calls.Load() != prevCalls {
		t.Fatalf("expected backoff to suppress immediate retry (calls %d -> %d)", prevCalls, calls.Load())
	}
}
