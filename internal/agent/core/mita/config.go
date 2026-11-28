package mita

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"

	"github.com/hurried9326/mcui/pkg/mieru"
	"github.com/hurried9326/mcui/pkg/proto"
)

// RenderConfig merges bindings and users into a single server instance. Conflicting
// explicitly configured global values are rejected instead of silently ignored.
func RenderConfig(spec proto.DesiredCoreSpec) ([]byte, string, error) {
	bindings := make([]map[string]any, 0, len(spec.Inbounds))
	users := map[string]string{}
	globals := map[string]json.RawMessage{}
	globalProfile := ""
	for _, ib := range spec.Inbounds {
		if ib.Protocol != proto.ProtocolMieru {
			return nil, "", fmt.Errorf("unsupported mita protocol %q", ib.Protocol)
		}
		s, network, _, _, err := mieru.Parse(ib.Settings, ib.StreamSettings, ib.Port)
		if err != nil {
			return nil, "", err
		}
		profile := mieru.InferProfile(s, network)
		if profile != "custom" {
			if globalProfile != "" && globalProfile != profile {
				return nil, "", fmt.Errorf("conflicting Mieru profiles %s and %s", globalProfile, profile)
			}
			globalProfile = profile
		}
		binding := map[string]any{"protocol": network}
		if s.PortRange != "" {
			binding["portRange"] = s.PortRange
		} else {
			binding["port"] = ib.Port
		}
		bindings = append(bindings, binding)
		for _, u := range ib.Users {
			if u.Email == "" || u.Password == "" {
				return nil, "", fmt.Errorf("Mieru username and password required")
			}
			if p, ok := users[u.Email]; ok && p != u.Password {
				return nil, "", fmt.Errorf("conflicting passwords for %q", u.Email)
			}
			users[u.Email] = u.Password
		}
		fields := map[string]any{}
		if s.MTU != 0 {
			fields["mtu"] = s.MTU
		}
		if s.LoggingLevel != "" {
			fields["loggingLevel"] = s.LoggingLevel
		}
		dns := map[string]any{}
		if len(s.DNS) > 0 && string(s.DNS) != "null" {
			if err := json.Unmarshal(s.DNS, &dns); err != nil {
				return nil, "", err
			}
		}
		if s.DualStack != "" {
			if existing, ok := dns["dualStack"]; ok && existing != s.DualStack {
				return nil, "", fmt.Errorf("conflicting Mieru DNS dualStack settings")
			}
			dns["dualStack"] = s.DualStack
		}
		if len(dns) > 0 {
			fields["dns"] = dns
		}
		if len(s.TrafficPattern) > 0 && string(s.TrafficPattern) != "null" {
			var pattern any
			if err := json.Unmarshal(s.TrafficPattern, &pattern); err != nil {
				return nil, "", err
			}
			fields["trafficPattern"] = pattern
		}
		for key, value := range fields {
			v, err := json.Marshal(value)
			if err != nil {
				return nil, "", err
			}
			if prev, ok := globals[key]; ok && string(prev) != string(v) {
				return nil, "", fmt.Errorf("conflicting Mieru global setting %s", key)
			}
			globals[key] = v
		}
	}
	if globalProfile == "iplc" {
		if _, configured := globals["trafficPattern"]; configured {
			return nil, "", errors.New("Mieru IPLC profile conflicts with an enabled traffic pattern")
		}
	}
	names := make([]string, 0, len(users))
	for n := range users {
		names = append(names, n)
	}
	sort.Strings(names)
	userList := make([]map[string]string, 0, len(names))
	for _, n := range names {
		userList = append(userList, map[string]string{"name": n, "password": users[n]})
	}
	config := map[string]any{"portBindings": bindings, "users": userList}
	for k, v := range globals {
		config[k] = v
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:16]), nil
}
