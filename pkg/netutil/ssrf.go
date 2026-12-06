package netutil

import (
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"syscall"
	"time"
)

var (
	// ErrRestrictedIP is returned when an outbound connection resolves to a blocked IP range.
	ErrRestrictedIP = errors.New("outbound connection to restricted or private IP address is blocked")
	// ErrRedirectBlocked is returned when an HTTP client refuses to follow an automatic redirect.
	ErrRedirectBlocked = errors.New("automatic HTTP redirects are blocked")
)

var (
	cgnatNet      = mustParseCIDR("100.64.0.0/10")
	awsMetadataV6 = mustParseCIDR("fd00:ec2::254/128")
)

func mustParseCIDR(s string) *net.IPNet {
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		panic(err)
	}
	return n
}

// Policy controls outbound destination IP restrictions.
type Policy struct {
	AllowPrivate  bool
	AllowLoopback bool
	AllowedCIDRs  []*net.IPNet
}

// StrictPolicy blocks all loopback, private, link-local, metadata, multicast, and unspecified IPs.
func StrictPolicy() Policy {
	return Policy{}
}

// IntegrationPolicy returns the outbound policy for Master integrations (LDAP, SMTP, Webhook, S3, WebDAV).
// By default it blocks private/loopback/metadata targets, unless explicitly permitted via
// MCUI_ALLOW_PRIVATE_INTEGRATIONS=1 (allows RFC1918/loopback while keeping link-local metadata blocked)
// or MCUI_INTEGRATION_ALLOW_CIDRS (comma-separated IPs or CIDRs).
func IntegrationPolicy() Policy {
	p := Policy{}
	if v := strings.TrimSpace(os.Getenv("MCUI_ALLOW_PRIVATE_INTEGRATIONS")); v == "1" || strings.EqualFold(v, "true") {
		p.AllowPrivate = true
		p.AllowLoopback = true
	}
	if raw := strings.TrimSpace(os.Getenv("MCUI_INTEGRATION_ALLOW_CIDRS")); raw != "" {
		for _, item := range strings.Split(raw, ",") {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			if _, cidr, err := net.ParseCIDR(item); err == nil {
				p.AllowedCIDRs = append(p.AllowedCIDRs, cidr)
				continue
			}
			if ip := net.ParseIP(strings.Trim(item, "[]")); ip != nil {
				bits := 128
				if ip4 := ip.To4(); ip4 != nil {
					ip = ip4
					bits = 32
				}
				p.AllowedCIDRs = append(p.AllowedCIDRs, &net.IPNet{
					IP:   ip,
					Mask: net.CIDRMask(bits, bits),
				})
			}
		}
	}
	return p
}

// IsMetadataOrLinkLocal reports whether ip belongs to link-local or cloud metadata ranges.
func IsMetadataOrLinkLocal(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
	}
	return ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || awsMetadataV6.Contains(ip)
}

// IsRestrictedIP reports whether ip is non-public (loopback, private, link-local, CGNAT, multicast, unspecified).
func IsRestrictedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
	}
	if ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified() {
		return true
	}
	if cgnatNet.Contains(ip) || awsMetadataV6.Contains(ip) {
		return true
	}
	return false
}

// CheckIP validates a resolved IP against the given policy.
func (p Policy) CheckIP(ip net.IP) error {
	if ip == nil {
		return ErrRestrictedIP
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
	}
	for _, cidr := range p.AllowedCIDRs {
		if cidr.Contains(ip) {
			return nil
		}
	}
	if IsMetadataOrLinkLocal(ip) || ip.IsUnspecified() || ip.IsMulticast() || ip.IsInterfaceLocalMulticast() {
		return fmt.Errorf("%w: %s", ErrRestrictedIP, ip.String())
	}
	if ip.IsLoopback() && !p.AllowLoopback {
		return fmt.Errorf("%w: %s", ErrRestrictedIP, ip.String())
	}
	if (ip.IsPrivate() || cgnatNet.Contains(ip)) && !p.AllowPrivate {
		return fmt.Errorf("%w: %s", ErrRestrictedIP, ip.String())
	}
	return nil
}

// NewSafeDialer returns a net.Dialer whose Control hook enforces the given IP policy after DNS resolution.
func NewSafeDialer(timeout time.Duration, policy Policy) *net.Dialer {
	return NewDynamicSafeDialer(timeout, func() Policy { return policy })
}

// NewDynamicSafeDialer returns a net.Dialer whose Control hook evaluates policyFn on each connection attempt.
func NewDynamicSafeDialer(timeout time.Duration, policyFn func() Policy) *net.Dialer {
	return &net.Dialer{
		Timeout: timeout,
		Control: func(_ string, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return fmt.Errorf("%w: invalid address %q", ErrRestrictedIP, address)
			}
			if idx := strings.IndexByte(host, '%'); idx >= 0 {
				host = host[:idx]
			}
			ip := net.ParseIP(host)
			return policyFn().CheckIP(ip)
		},
	}
}

// ValidateHTTPURL validates that rawURL uses http or https (or only https if requireHTTPS is true) and has a non-empty host.
func ValidateHTTPURL(rawURL string, requireHTTPS bool) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, fmt.Errorf("invalid URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if requireHTTPS {
		if scheme != "https" {
			return nil, fmt.Errorf("URL scheme must be https, got %q", u.Scheme)
		}
	} else if scheme != "http" && scheme != "https" {
		return nil, fmt.Errorf("URL scheme must be http or https, got %q", u.Scheme)
	}
	if strings.TrimSpace(u.Hostname()) == "" {
		return nil, errors.New("URL host is required")
	}
	return u, nil
}

// NewSafeHTTPClient builds an HTTP client that enforces the IP policy at dial time and blocks redirects by default.
func NewSafeHTTPClient(timeout time.Duration, policy Policy, allowRedirects bool) *http.Client {
	return NewDynamicSafeHTTPClient(timeout, func() Policy { return policy }, allowRedirects)
}

// NewDynamicSafeHTTPClient builds an HTTP client whose dialer evaluates policyFn per connection.
func NewDynamicSafeHTTPClient(timeout time.Duration, policyFn func() Policy, allowRedirects bool) *http.Client {
	dialer := NewDynamicSafeDialer(15*time.Second, policyFn)
	tr := &http.Transport{
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          16,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
	}
	client := &http.Client{
		Timeout:   timeout,
		Transport: tr,
	}
	if !allowRedirects {
		client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return ErrRedirectBlocked
		}
	} else {
		client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("stopped after 5 redirects")
			}
			if _, err := ValidateHTTPURL(req.URL.String(), true); err != nil {
				return err
			}
			return nil
		}
	}
	return client
}
