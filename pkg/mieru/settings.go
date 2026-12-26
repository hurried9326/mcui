package mieru

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

type Settings struct {
	Profile              string          `json:"profile,omitempty"`
	PortRange            string          `json:"portRange,omitempty"`
	MTU                  int             `json:"mtu,omitempty"`
	LoggingLevel         string          `json:"loggingLevel,omitempty"`
	DualStack            string          `json:"dualStack,omitempty"`
	DNS                  json.RawMessage `json:"dns,omitempty"`
	TrafficPattern       json.RawMessage `json:"trafficPattern,omitempty"`
	Multiplexing         string          `json:"multiplexing,omitempty"`
	HandshakeMode        string          `json:"handshakeMode,omitempty"`
	ClientTrafficPattern string          `json:"clientTrafficPattern,omitempty"`
}

func Parse(settings, stream json.RawMessage, port int) (Settings, string, int, int, error) {
	var s Settings
	if len(settings) > 0 && string(settings) != "null" {
		if err := json.Unmarshal(settings, &s); err != nil {
			return s, "", 0, 0, fmt.Errorf("invalid Mieru settings: %w", err)
		}
	}
	switch s.Profile {
	case "", "iplc", "balanced", "stealth", "custom":
	default:
		return s, "", 0, 0, errors.New("invalid Mieru profile")
	}
	var st struct {
		Network string `json:"network"`
	}
	if len(stream) > 0 && string(stream) != "null" {
		if err := json.Unmarshal(stream, &st); err != nil {
			return s, "", 0, 0, fmt.Errorf("invalid Mieru stream settings: %w", err)
		}
	}
	network := strings.ToUpper(st.Network)
	if network == "" {
		network = "TCP"
	}
	if network != "TCP" && network != "UDP" {
		return s, "", 0, 0, errors.New("Mieru network must be TCP or UDP")
	}
	if s.Profile != "" && s.Profile != "custom" {
		preset := s
		preset.Profile = ""
		if InferProfile(preset, network) != s.Profile {
			return s, "", 0, 0, errors.New("Mieru profile does not match its settings")
		}
	}
	start, end, err := ParsePortRange(s.PortRange, port)
	if err != nil {
		return s, "", 0, 0, err
	}
	if s.MTU != 0 && (s.MTU < 1280 || s.MTU > 1400) {
		return s, "", 0, 0, errors.New("Mieru MTU must be between 1280 and 1400")
	}
	if len(s.DNS) > 0 && string(s.DNS) != "null" {
		var object map[string]json.RawMessage
		if json.Unmarshal(s.DNS, &object) != nil || object == nil {
			return s, "", 0, 0, errors.New("dns must be a JSON object")
		}
	}
	if len(s.TrafficPattern) > 0 && string(s.TrafficPattern) != "null" {
		var obj map[string]json.RawMessage
		if json.Unmarshal(s.TrafficPattern, &obj) != nil || obj == nil {
			return s, "", 0, 0, errors.New("trafficPattern must be a JSON object")
		}
	}
	return s, network, start, end, nil
}

// ParsePortRange resolves a Mieru port binding, including single-port bindings.
func ParsePortRange(portRange string, port int) (int, int, error) {
	start, end := port, port
	if portRange != "" {
		parts := strings.Split(portRange, "-")
		if len(parts) != 2 {
			return 0, 0, errors.New("invalid Mieru port range")
		}
		var e1, e2 error
		start, e1 = strconv.Atoi(parts[0])
		end, e2 = strconv.Atoi(parts[1])
		if e1 != nil || e2 != nil || start > end {
			return 0, 0, errors.New("invalid Mieru port range")
		}
	}
	if start < 1 || end > 65535 {
		return 0, 0, errors.New("Mieru ports must be between 1 and 65535")
	}
	return start, end, nil
}

// InferProfile recognizes the built-in Mieru presets from the effective
// server/client values. It also understands profile metadata written by MCUI.
func InferProfile(s Settings, network string) string {
	if s.Profile != "" {
		return s.Profile
	}
	network = strings.ToUpper(network)
	if network != "TCP" || (s.MTU != 0 && s.MTU != 1400) ||
		(s.Multiplexing != "" && s.Multiplexing != "MULTIPLEXING_OFF") ||
		(s.HandshakeMode != "" && s.HandshakeMode != "HANDSHAKE_NO_WAIT") {
		return "custom"
	}
	if len(s.TrafficPattern) == 0 || string(s.TrafficPattern) == "null" {
		return "iplc"
	}
	var p struct {
		Nonce struct {
			Type    string `json:"type"`
			MinLen  int    `json:"minLen"`
			MaxLen  int    `json:"maxLen"`
			ApplyUD bool   `json:"applyToAllUDPPacket"`
		} `json:"nonce"`
		Padding struct {
			Middle int `json:"maxMiddlePaddingLen"`
			End    int `json:"maxEndPaddingLen"`
		} `json:"padding"`
		TCPFragment struct {
			Enable bool `json:"enable"`
		} `json:"tcpFragment"`
	}
	if json.Unmarshal(s.TrafficPattern, &p) != nil || p.Nonce.Type != "NONCE_TYPE_PRINTABLE" || !p.Nonce.ApplyUD {
		return "custom"
	}
	if p.Nonce.MinLen == 4 && p.Nonce.MaxLen == 8 && p.Padding.Middle == 0 && p.Padding.End == 128 && !p.TCPFragment.Enable {
		return "balanced"
	}
	if p.Nonce.MinLen == 6 && p.Nonce.MaxLen == 12 && p.Padding.Middle == 64 && p.Padding.End == 255 && p.TCPFragment.Enable {
		return "stealth"
	}
	return "custom"
}
