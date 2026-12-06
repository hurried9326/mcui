package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/hurried9326/mcui/pkg/proto"
)

type hopRule struct {
	ports string
	port  int
}

type portHopManager struct {
	mu     sync.Mutex
	byCore map[proto.CoreType][]hopRule
}

func newPortHopManager() *portHopManager {
	return &portHopManager{byCore: make(map[proto.CoreType][]hopRule)}
}

func (m *portHopManager) sync(ctx context.Context, coreType proto.CoreType, spec proto.DesiredCoreSpec) error {
	rules, err := hopRulesForSpec(spec)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next := make(map[proto.CoreType][]hopRule, len(m.byCore)+1)
	for core, existing := range m.byCore {
		next[core] = existing
	}
	if len(rules) == 0 {
		delete(next, coreType)
	} else {
		next[coreType] = rules
	}
	combined, err := combineHopRules(next)
	if err != nil {
		return err
	}
	if len(combined) == 0 && len(m.byCore) == 0 {
		_ = m.apply(ctx, combined)
		m.byCore = next
		return nil
	}
	if err := m.apply(ctx, combined); err != nil {
		return err
	}
	m.byCore = next
	return nil
}

const maxHopRuleSegments = 64

func hopRulesForSpec(spec proto.DesiredCoreSpec) ([]hopRule, error) {
	var rules []hopRule
	for _, inbound := range spec.Inbounds {
		if inbound.Protocol != proto.ProtocolHysteria2 || len(inbound.Settings) == 0 {
			continue
		}
		var settings map[string]any
		if err := json.Unmarshal(inbound.Settings, &settings); err != nil {
			return nil, fmt.Errorf("hysteria2 inbound %q has invalid settings: %w", inbound.Tag, err)
		}
		managed, _ := settings["manageHopPorts"].(bool)
		if !managed {
			continue
		}
		ports, _ := settings["hopPorts"].(string)
		if strings.TrimSpace(ports) == "" {
			return nil, fmt.Errorf("hysteria2 inbound %q requires hopPorts when firewall management is enabled", inbound.Tag)
		}
		if inbound.Port < 1 || inbound.Port > 65535 {
			return nil, fmt.Errorf("hysteria2 inbound %q has an invalid listening port", inbound.Tag)
		}
		for _, portRange := range strings.Split(ports, ",") {
			if len(rules) >= maxHopRuleSegments {
				return nil, fmt.Errorf("hysteria2 hopPorts exceeds maximum %d segments", maxHopRuleSegments)
			}
			normalized, err := normalizeHopPortRange(strings.TrimSpace(portRange))
			if err != nil {
				return nil, fmt.Errorf("hysteria2 inbound %q hopPorts: %w", inbound.Tag, err)
			}
			rules = append(rules, hopRule{ports: normalized, port: inbound.Port})
		}
	}
	return rules, nil
}

func normalizeHopPortRange(value string) (string, error) {
	parts := strings.Split(value, "-")
	if len(parts) < 1 || len(parts) > 2 {
		return "", errors.New("expected comma-separated ports or ranges")
	}
	start, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil || start < 1 || start > 65535 {
		return "", errors.New("port must be between 1 and 65535")
	}
	end := start
	if len(parts) == 2 {
		end, err = strconv.Atoi(strings.TrimSpace(parts[1]))
		if err != nil || end < start || end > 65535 {
			return "", errors.New("port range end must be between its start and 65535")
		}
	}
	if start == end {
		return strconv.Itoa(start), nil
	}
	return fmt.Sprintf("%d-%d", start, end), nil
}

type hopInterval struct {
	start int
	end   int
	port  int
}

func parseHopRuleInterval(rule hopRule) (hopInterval, error) {
	parts := strings.Split(rule.ports, "-")
	if len(parts) < 1 || len(parts) > 2 {
		return hopInterval{}, fmt.Errorf("invalid hop port range %q", rule.ports)
	}
	start, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil || start < 1 || start > 65535 {
		return hopInterval{}, fmt.Errorf("invalid hop port %q", rule.ports)
	}
	end := start
	if len(parts) == 2 {
		end, err = strconv.Atoi(strings.TrimSpace(parts[1]))
		if err != nil || end < start || end > 65535 {
			return hopInterval{}, fmt.Errorf("invalid hop port range %q", rule.ports)
		}
	}
	return hopInterval{start: start, end: end, port: rule.port}, nil
}

func formatHopInterval(iv hopInterval) hopRule {
	if iv.start == iv.end {
		return hopRule{ports: strconv.Itoa(iv.start), port: iv.port}
	}
	return hopRule{ports: fmt.Sprintf("%d-%d", iv.start, iv.end), port: iv.port}
}

func combineHopRules(byCore map[proto.CoreType][]hopRule) ([]hopRule, error) {
	var intervals []hopInterval
	for _, coreRules := range byCore {
		for _, rule := range coreRules {
			if len(intervals) >= maxHopRuleSegments {
				return nil, fmt.Errorf("total Hysteria 2 hopPort segments exceed maximum %d", maxHopRuleSegments)
			}
			iv, err := parseHopRuleInterval(rule)
			if err != nil {
				return nil, err
			}
			intervals = append(intervals, iv)
		}
	}
	if len(intervals) == 0 {
		return nil, nil
	}
	sort.Slice(intervals, func(i, j int) bool {
		if intervals[i].start != intervals[j].start {
			return intervals[i].start < intervals[j].start
		}
		if intervals[i].end != intervals[j].end {
			return intervals[i].end < intervals[j].end
		}
		return intervals[i].port < intervals[j].port
	})
	merged := []hopInterval{intervals[0]}
	for _, cur := range intervals[1:] {
		last := &merged[len(merged)-1]
		if cur.start <= last.end {
			if cur.port != last.port {
				return nil, fmt.Errorf("managed Hysteria 2 port %d maps to multiple listener ports", cur.start)
			}
			if cur.end > last.end {
				last.end = cur.end
			}
			continue
		}
		if cur.start == last.end+1 && cur.port == last.port {
			last.end = cur.end
			continue
		}
		merged = append(merged, cur)
	}
	rules := make([]hopRule, 0, len(merged))
	for _, iv := range merged {
		rules = append(rules, formatHopInterval(iv))
	}
	return rules, nil
}

func (m *portHopManager) apply(ctx context.Context, rules []hopRule) error {
	if runtime.GOOS != "linux" {
		if len(rules) == 0 {
			return nil
		}
		return errors.New("automatic Hysteria 2 port forwarding requires Linux")
	}
	if _, err := exec.LookPath("nft"); err == nil {
		if err := m.applyNFT(ctx, rules); err == nil {
			return nil
		}
	}
	if _, err := exec.LookPath("iptables"); err == nil {
		if err := m.applyIPTables(ctx, rules); err == nil {
			return nil
		} else {
			return fmt.Errorf("apply Hysteria 2 forwarding with iptables: %w", err)
		}
	}
	if len(rules) == 0 {
		return nil
	}
	return errors.New("automatic Hysteria 2 port forwarding requires nft or iptables")
}

func (m *portHopManager) applyNFT(ctx context.Context, rules []hopRule) error {
	if len(rules) == 0 {
		if err := exec.CommandContext(ctx, "nft", "delete", "table", "inet", "mcui_hysteria_hop").Run(); err != nil {
			return nil
		}
		return nil
	}
	if err := exec.CommandContext(ctx, "nft", "list", "chain", "inet", "mcui_hysteria_hop", "prerouting").Run(); err != nil {
		if err := exec.CommandContext(ctx, "nft", "add", "table", "inet", "mcui_hysteria_hop").Run(); err != nil {
			return err
		}
		if err := exec.CommandContext(ctx, "nft", "add", "chain", "inet", "mcui_hysteria_hop", "prerouting", "{", "type", "nat", "hook", "prerouting", "priority", "dstnat", ";", "policy", "accept", ";", "}").Run(); err != nil {
			return err
		}
	}
	var script strings.Builder
	script.WriteString("flush chain inet mcui_hysteria_hop prerouting\n")
	for _, rule := range rules {
		script.WriteString(fmt.Sprintf("add rule inet mcui_hysteria_hop prerouting udp dport %s redirect to :%d\n", rule.ports, rule.port))
	}
	cmd := exec.CommandContext(ctx, "nft", "-f", "-")
	cmd.Stdin = strings.NewReader(script.String())
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("nft apply failed: %s: %w", strings.TrimSpace(string(output)), err)
	}
	return nil
}

func (m *portHopManager) applyIPTables(ctx context.Context, rules []hopRule) error {
	const table = "MCUI_HYSTERIA_HOP"
	if len(rules) == 0 {
		if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-F", table).Run(); err != nil {
			return nil
		}
		_ = exec.CommandContext(ctx, "iptables", "-t", "nat", "-D", "PREROUTING", "-j", table).Run()
		return exec.CommandContext(ctx, "iptables", "-t", "nat", "-X", table).Run()
	}
	if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-S", table).Run(); err != nil {
		if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-N", table).Run(); err != nil {
			return err
		}
	}
	if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-C", "PREROUTING", "-j", table).Run(); err != nil {
		if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-I", "PREROUTING", "1", "-j", table).Run(); err != nil {
			return err
		}
	}
	if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-F", table).Run(); err != nil {
		return err
	}
	for _, rule := range rules {
		if err := exec.CommandContext(ctx, "iptables", "-t", "nat", "-A", table, "-p", "udp", "--dport", rule.ports, "-j", "REDIRECT", "--to-ports", strconv.Itoa(rule.port)).Run(); err != nil {
			return err
		}
	}
	return nil
}
