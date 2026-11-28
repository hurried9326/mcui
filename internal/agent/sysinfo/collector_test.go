package sysinfo

import (
	"math"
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
