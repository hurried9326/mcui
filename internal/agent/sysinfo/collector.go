package sysinfo

import (
	"context"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/hurried9326/mcui/pkg/proto"
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"
)

type Collector struct {
	mu            sync.Mutex
	cpuSample     cpu.TimesStat
	cpuSampleAt   time.Time
	cpuPercent    float64
	cpuReady      bool
	lastSample    time.Time
	lastBytesUp   uint64
	lastBytesDn   uint64
	publicIPv4    string
	publicIPv6    string
	ipFetchedAt   time.Time
	ipNextRetryAt time.Time
	ipFailCount   int
	ipRefreshing  bool
	ipProbeFn     func(context.Context, string) string
}

func NewCollector() *Collector {
	return &Collector{
		ipProbeFn: probeIP,
	}
}

func (c *Collector) Collect(ctx context.Context) proto.SystemMetrics {
	hostname, _ := os.Hostname()
	cores, _ := cpu.Counts(true)
	cpuPct := c.collectCPU(ctx)

	var memUsed, memTotal uint64
	if vm, err := mem.VirtualMemoryWithContext(ctx); err == nil && vm != nil {
		memUsed = vm.Used
		memTotal = vm.Total
	}

	var diskUsed, diskTotal uint64
	rootPath := "/"
	if runtime.GOOS == "windows" {
		rootPath = "C:\\"
	}
	if du, err := disk.UsageWithContext(ctx, rootPath); err == nil && du != nil {
		diskUsed = du.Used
		diskTotal = du.Total
	}

	uptime, _ := host.UptimeWithContext(ctx)

	var totalUp, totalDown, rateUp, rateDown uint64
	if counters, err := gnet.IOCountersWithContext(ctx, false); err == nil && len(counters) > 0 {
		totalUp = counters[0].BytesSent
		totalDown = counters[0].BytesRecv
		now := time.Now()

		c.mu.Lock()
		if !c.lastSample.IsZero() {
			elapsed := now.Sub(c.lastSample).Seconds()
			if elapsed > 0.2 {
				if totalUp >= c.lastBytesUp {
					rateUp = uint64(float64(totalUp-c.lastBytesUp) / elapsed)
				}
				if totalDown >= c.lastBytesDn {
					rateDown = uint64(float64(totalDown-c.lastBytesDn) / elapsed)
				}
			}
		}
		c.lastSample = now
		c.lastBytesUp = totalUp
		c.lastBytesDn = totalDown
		c.mu.Unlock()
	}

	ipv4, ipv6 := c.resolvePublicIPs(ctx)

	return proto.SystemMetrics{
		Hostname:     hostname,
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		PublicIPv4:   ipv4,
		PublicIPv6:   ipv6,
		CPUPercent:   cpuPct,
		CPUCores:     cores,
		MemUsed:      memUsed,
		MemTotal:     memTotal,
		DiskUsed:     diskUsed,
		DiskTotal:    diskTotal,
		NetUpRate:    rateUp,
		NetDownRate:  rateDown,
		NetUpTotal:   totalUp,
		NetDownTotal: totalDown,
		Uptime:       uptime,
	}
}

// collectCPU keeps the sampling baseline independent of other collectors and
// ignores rapid reports, which would otherwise measure a very short interval.
func (c *Collector) collectCPU(ctx context.Context) float64 {
	c.mu.Lock()
	defer c.mu.Unlock()

	now := time.Now()
	if !c.shouldSampleCPU(now) {
		return c.cpuPercent
	}
	times, err := cpu.TimesWithContext(ctx, false)
	if err != nil || len(times) == 0 {
		return c.cpuPercent
	}
	return c.updateCPU(times[0], now)
}

func (c *Collector) shouldSampleCPU(now time.Time) bool {
	return c.cpuSampleAt.IsZero() || now.Sub(c.cpuSampleAt) >= 3*time.Second
}

// updateCPU must be called with c.mu held. The exponential average uses
// elapsed time so irregular report intervals have a consistent effect.
func (c *Collector) updateCPU(sample cpu.TimesStat, now time.Time) float64 {
	if !c.cpuSampleAt.IsZero() {
		oldTotal, oldBusy := cpuTotals(c.cpuSample)
		newTotal, newBusy := cpuTotals(sample)
		total, busy := newTotal-oldTotal, newBusy-oldBusy
		if total > 0 && busy >= 0 {
			percent := math.Max(0, math.Min(100, busy/total*100))
			if c.cpuReady {
				weight := 1 - math.Exp(-now.Sub(c.cpuSampleAt).Seconds()/12)
				c.cpuPercent += weight * (percent - c.cpuPercent)
			} else {
				c.cpuPercent = percent
				c.cpuReady = true
			}
		}
	}
	c.cpuSample, c.cpuSampleAt = sample, now
	return c.cpuPercent
}

func cpuTotals(t cpu.TimesStat) (total, busy float64) {
	total = t.User + t.System + t.Idle + t.Nice + t.Iowait + t.Irq + t.Softirq + t.Steal + t.Guest + t.GuestNice
	if runtime.GOOS == "linux" {
		total -= t.Guest + t.GuestNice // Linux already includes guest time in user/nice.
	}
	return total, total - t.Idle - t.Iowait
}

func (c *Collector) resolvePublicIPs(_ context.Context) (string, string) {
	now := time.Now()
	c.mu.Lock()
	v4, v6 := c.publicIPv4, c.publicIPv6
	shouldRefresh := !c.ipRefreshing &&
		(c.ipNextRetryAt.IsZero() || !now.Before(c.ipNextRetryAt)) &&
		(c.ipFetchedAt.IsZero() || now.Sub(c.ipFetchedAt) >= 10*time.Minute)
	if shouldRefresh {
		c.ipRefreshing = true
		probeFn := c.ipProbeFn
		if probeFn == nil {
			probeFn = probeIP
		}
		go c.refreshPublicIPs(probeFn)
	}
	c.mu.Unlock()
	return v4, v6
}

func (c *Collector) refreshPublicIPs(probeFn func(context.Context, string) string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	var (
		v4, v6 string
		wg     sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		v4 = parsePublicIP(probeFn(ctx, "https://api4.ipify.org"), false)
	}()
	go func() {
		defer wg.Done()
		v6 = parsePublicIP(probeFn(ctx, "https://api6.ipify.org"), true)
	}()
	wg.Wait()

	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ipRefreshing = false
	if v4 != "" {
		c.publicIPv4 = v4
	}
	if v6 != "" {
		c.publicIPv6 = v6
	}
	if v4 != "" || v6 != "" {
		c.ipFailCount = 0
		c.ipFetchedAt = now
		c.ipNextRetryAt = now.Add(10 * time.Minute)
		return
	}
	c.ipFailCount++
	shift := c.ipFailCount - 1
	if shift > 4 {
		shift = 4
	}
	backoff := time.Minute << shift
	if backoff > 10*time.Minute {
		backoff = 10 * time.Minute
	}
	c.ipNextRetryAt = now.Add(backoff)
}

func parsePublicIP(raw string, wantV6 bool) string {
	ip := net.ParseIP(strings.TrimSpace(raw))
	if ip == nil {
		return ""
	}
	isV4 := ip.To4() != nil
	if wantV6 && isV4 {
		return ""
	}
	if !wantV6 && !isV4 {
		return ""
	}
	return ip.String()
}

func probeIP(parent context.Context, endpoint string) string {
	ctx, cancel := context.WithTimeout(parent, 2500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ""
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 128))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}
