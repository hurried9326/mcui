package netutil

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// ParseEnvDirs returns non-empty cleaned directories from envKey (comma-separated)
// appended with extraDirs, or defaults appended with extraDirs if envKey is unset.
func ParseEnvDirs(envKey string, defaults []string, extraDirs ...string) []string {
	var base []string
	if raw := strings.TrimSpace(os.Getenv(envKey)); raw != "" {
		for _, item := range strings.Split(raw, ",") {
			if p := strings.TrimSpace(item); p != "" {
				base = append(base, filepath.Clean(p))
			}
		}
	} else {
		for _, item := range defaults {
			if p := strings.TrimSpace(item); p != "" {
				base = append(base, filepath.Clean(p))
			}
		}
	}
	for _, extra := range extraDirs {
		if p := strings.TrimSpace(extra); p != "" {
			base = append(base, filepath.Clean(p))
		}
	}
	return base
}

func resolveWithExistingAncestor(p string) (string, error) {
	cleaned := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return resolved, nil
	}
	var suffix []string
	cur := cleaned
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return cleaned, nil
		}
		suffix = append([]string{filepath.Base(cur)}, suffix...)
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := append([]string{resolved}, suffix...)
			return filepath.Join(parts...), nil
		}
	}
}

// ValidatePathInDirs ensures rawPath is an absolute path residing strictly inside one of allowedDirs
// after symlink resolution of existing path components.
func ValidatePathInDirs(rawPath string, allowedDirs []string) (string, error) {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return "", errors.New("file path is required")
	}
	cleaned := filepath.Clean(trimmed)
	if !filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("path %q must be absolute", rawPath)
	}
	resolvedTarget, err := resolveWithExistingAncestor(cleaned)
	if err != nil {
		return "", fmt.Errorf("resolve path %q: %w", rawPath, err)
	}
	for _, dir := range allowedDirs {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			continue
		}
		absDir, err := filepath.Abs(dir)
		if err != nil {
			continue
		}
		resolvedDir, err := resolveWithExistingAncestor(absDir)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(resolvedDir, resolvedTarget)
		if err != nil {
			continue
		}
		if rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return cleaned, nil
		}
	}
	return "", fmt.Errorf("path %q is outside allowed directories", rawPath)
}

// ValidateExternalURL validates an http(s) URL and rejects localhost, internal suffixes, and restricted IP literals.
func ValidateExternalURL(rawURL string, requireHTTPS bool) (*url.URL, error) {
	u, err := ValidateHTTPURL(rawURL, requireHTTPS)
	if err != nil {
		return nil, err
	}
	host := strings.ToLower(strings.Trim(strings.TrimSpace(u.Hostname()), "[]"))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return nil, fmt.Errorf("local or internal host %q is not allowed", u.Hostname())
	}
	if ip := net.ParseIP(host); ip != nil {
		if err := StrictPolicy().CheckIP(ip); err != nil {
			return nil, err
		}
	}
	return u, nil
}

// AllowedSingboxRuleSetDirs returns the controlled directories permitted for local sing-box rule_set files.
func AllowedSingboxRuleSetDirs() []string {
	defaults := []string{"/etc/mcui/rulesets", "/var/lib/mcui/rulesets", "/etc/sing-box/rulesets"}
	return ParseEnvDirs("MCUI_ALLOWED_RULESET_DIRS", defaults)
}

// ValidateSingboxRuleSet validates a sing-box route.rule_set entry for safe local path or remote HTTPS URL.
func ValidateSingboxRuleSet(rs map[string]any) error {
	typ, _ := rs["type"].(string)
	typ = strings.TrimSpace(typ)
	switch typ {
	case "remote":
		rawURL, _ := rs["url"].(string)
		if _, err := ValidateExternalURL(rawURL, true); err != nil {
			return fmt.Errorf("invalid remote rule_set url: %w", err)
		}
	case "local":
		rawPath, _ := rs["path"].(string)
		if _, err := ValidatePathInDirs(rawPath, AllowedSingboxRuleSetDirs()); err != nil {
			return fmt.Errorf("invalid local rule_set path: %w", err)
		}
	default:
		return fmt.Errorf("unsupported rule_set type %q", typ)
	}
	return nil
}

// ValidateHysteria2Masquerade rejects file:// / directory masquerade configurations and restricts proxy URLs.
func ValidateHysteria2Masquerade(masq any) error {
	switch v := masq.(type) {
	case string:
		trimmed := strings.TrimSpace(v)
		if trimmed == "" {
			return nil
		}
		if strings.HasPrefix(strings.ToLower(trimmed), "file:") {
			return errors.New("hysteria2 masquerade file:// URLs are not permitted")
		}
		if strings.Contains(trimmed, "://") {
			if _, err := ValidateExternalURL(trimmed, false); err != nil {
				return fmt.Errorf("invalid hysteria2 masquerade URL: %w", err)
			}
		}
		return nil
	case map[string]any:
		rawTyp, _ := v["type"].(string)
		typ := strings.ToLower(strings.TrimSpace(rawTyp))
		if typ == "file" {
			return errors.New("hysteria2 masquerade type \"file\" is not permitted")
		}
		if _, hasDir := v["directory"]; hasDir {
			return errors.New("hysteria2 masquerade directory is not permitted")
		}
		rawURL, _ := v["url"].(string)
		if strings.TrimSpace(rawURL) != "" {
			if _, err := ValidateExternalURL(rawURL, false); err != nil {
				return fmt.Errorf("invalid hysteria2 masquerade URL: %w", err)
			}
		} else if typ == "proxy" {
			return errors.New("hysteria2 proxy masquerade requires a valid url")
		}
		if typ != "" && typ != "proxy" && typ != "string" {
			return fmt.Errorf("unsupported hysteria2 masquerade type %q", typ)
		}
		return nil
	default:
		return errors.New("invalid hysteria2 masquerade configuration")
	}
}
