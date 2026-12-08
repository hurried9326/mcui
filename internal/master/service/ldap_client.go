package service

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/hurried9326/mcui/pkg/netutil"
)

// Minimal RFC 4511 LDAPv3 client (BER encoding/decoding, Simple Bind, LDAPS/StartTLS,
// Search with full RFC 4515 filter parser) with zero third-party dependencies.

const (
	ldapStartTLSOID   = "1.3.6.1.4.1.1466.20037"
	ldapDialTimeout   = 10 * time.Second
	ldapSearchTimeout = 20 * time.Second
	ldapMaxEntries    = 10000
	ldapMaxTotalBytes = 16 << 20
)

type ldapEntry struct {
	DN    string
	Attrs map[string][]string
}

func (e ldapEntry) GetAttributeValue(name string) string {
	for k, vals := range e.Attrs {
		if strings.EqualFold(k, name) && len(vals) > 0 {
			return vals[0]
		}
	}
	return ""
}

type ldapConn struct {
	conn  net.Conn
	r     *bufio.Reader
	msgID int
}

func dialLDAP(ctx context.Context, host string, port int, useTLS, startTLS, insecureSkipVerify bool) (*ldapConn, error) {
	if strings.TrimSpace(host) == "" {
		return nil, errors.New("LDAP host is required")
	}
	if port <= 0 {
		if useTLS {
			port = 636
		} else {
			port = 389
		}
	}
	addr := net.JoinHostPort(strings.TrimSpace(host), strconv.Itoa(port))
	timeout := ldapDialTimeout
	if dl, ok := ctx.Deadline(); ok {
		if rem := time.Until(dl); rem > 0 && rem < timeout {
			timeout = rem
		}
	}
	tlsCfg := &tls.Config{
		ServerName:         strings.TrimSpace(host),
		InsecureSkipVerify: insecureSkipVerify,
		MinVersion:         tls.VersionTLS12,
	}

	dialer := netutil.NewSafeDialer(timeout, netutil.IntegrationPolicy())
	var conn net.Conn
	var err error
	if useTLS {
		conn, err = (&tls.Dialer{NetDialer: dialer, Config: tlsCfg}).DialContext(ctx, "tcp", addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return nil, fmt.Errorf("connect LDAP %s: %w", addr, err)
	}
	opTimeout := ldapSearchTimeout
	if dl, ok := ctx.Deadline(); ok {
		if rem := time.Until(dl); rem > 0 && rem < opTimeout {
			opTimeout = rem
		}
	}
	_ = conn.SetDeadline(time.Now().Add(opTimeout))

	c := &ldapConn{conn: conn, r: bufio.NewReader(conn)}
	if !useTLS && startTLS {
		if err := c.startTLS(tlsCfg); err != nil {
			_ = conn.Close()
			return nil, err
		}
	}
	return c, nil
}

func (c *ldapConn) Close() error {
	if c.conn == nil {
		return nil
	}
	// Best-effort UnbindRequest (APPLICATION 2, empty)
	c.msgID++
	msg := berEncodeSequence(
		berEncodeInt(c.msgID),
		berEncodeTLV(0x42, nil),
	)
	_, _ = c.conn.Write(msg)
	return c.conn.Close()
}

func (c *ldapConn) startTLS(tlsCfg *tls.Config) error {
	c.msgID++
	req := berEncodeSequence(
		berEncodeInt(c.msgID),
		berEncodeTLV(0x77, berEncodeTLV(0x80, []byte(ldapStartTLSOID))), // ExtendedRequest [APPLICATION 23]
	)
	if _, err := c.conn.Write(req); err != nil {
		return fmt.Errorf("send StartTLS: %w", err)
	}
	_, opTag, opVal, err := c.readMessage()
	if err != nil {
		return fmt.Errorf("read StartTLS response: %w", err)
	}
	if opTag != 0x78 { // ExtendedResponse [APPLICATION 24]
		return fmt.Errorf("unexpected StartTLS response tag 0x%02x", opTag)
	}
	code, diag, err := parseLDAPResult(opVal)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("StartTLS failed (code %d): %s", code, diag)
	}
	tlsConn := tls.Client(c.conn, tlsCfg)
	if err := tlsConn.Handshake(); err != nil {
		return fmt.Errorf("StartTLS handshake: %w", err)
	}
	c.conn = tlsConn
	c.r = bufio.NewReader(tlsConn)
	return nil
}

func (c *ldapConn) SimpleBind(dn, password string) error {
	c.msgID++
	bindBody := concatBytes(
		berEncodeInt(3), // version 3
		berEncodeOctetString([]byte(dn)),
		berEncodeTLV(0x80, []byte(password)), // simple auth [0]
	)
	req := berEncodeSequence(
		berEncodeInt(c.msgID),
		berEncodeTLV(0x60, bindBody), // BindRequest [APPLICATION 0]
	)
	if _, err := c.conn.Write(req); err != nil {
		return fmt.Errorf("send LDAP bind: %w", err)
	}
	_, opTag, opVal, err := c.readMessage()
	if err != nil {
		return fmt.Errorf("read LDAP bind response: %w", err)
	}
	if opTag != 0x61 { // BindResponse [APPLICATION 1]
		return fmt.Errorf("unexpected bind response tag 0x%02x", opTag)
	}
	code, diag, err := parseLDAPResult(opVal)
	if err != nil {
		return err
	}
	if code != 0 {
		if diag != "" {
			return fmt.Errorf("LDAP bind failed (code %d): %s", code, diag)
		}
		return fmt.Errorf("LDAP bind failed (code %d)", code)
	}
	return nil
}

func (c *ldapConn) Search(baseDN, filterStr string, attrs []string, sizeLimit int) ([]ldapEntry, error) {
	filterDER, err := encodeLDAPFilter(filterStr)
	if err != nil {
		return nil, fmt.Errorf("parse LDAP filter: %w", err)
	}
	var attrSeq []byte
	for _, a := range attrs {
		if trimmed := strings.TrimSpace(a); trimmed != "" {
			attrSeq = append(attrSeq, berEncodeOctetString([]byte(trimmed))...)
		}
	}
	effectiveLimit := sizeLimit
	if effectiveLimit <= 0 || effectiveLimit > ldapMaxEntries {
		effectiveLimit = ldapMaxEntries
	}
	searchBody := concatBytes(
		berEncodeOctetString([]byte(baseDN)),
		berEncodeEnumerated(2), // wholeSubtree
		berEncodeEnumerated(0), // neverDerefAliases
		berEncodeInt(effectiveLimit),
		berEncodeInt(15),        // timeLimit seconds
		berEncodeBoolean(false), // typesOnly
		filterDER,
		berEncodeTLV(0x30, attrSeq),
	)
	c.msgID++
	req := berEncodeSequence(
		berEncodeInt(c.msgID),
		berEncodeTLV(0x63, searchBody), // SearchRequest [APPLICATION 3]
	)
	if _, err := c.conn.Write(req); err != nil {
		return nil, fmt.Errorf("send LDAP search: %w", err)
	}

	var entries []ldapEntry
	totalBytes := 0
	for {
		_, opTag, opVal, err := c.readMessage()
		if err != nil {
			return nil, fmt.Errorf("read LDAP search response: %w", err)
		}
		totalBytes += len(opVal)
		if totalBytes > ldapMaxTotalBytes {
			return nil, fmt.Errorf("LDAP search response exceeded maximum byte limit (%d bytes)", ldapMaxTotalBytes)
		}
		switch opTag {
		case 0x64: // SearchResultEntry [APPLICATION 4]
			if len(entries) >= effectiveLimit {
				return nil, fmt.Errorf("LDAP search exceeded maximum entry limit (%d)", effectiveLimit)
			}
			entry, perr := parseSearchEntry(opVal)
			if perr != nil {
				return nil, perr
			}
			entries = append(entries, entry)
		case 0x73: // SearchResultReference [APPLICATION 19] - skip referrals
			continue
		case 0x65: // SearchResultDone [APPLICATION 5]
			code, diag, perr := parseLDAPResult(opVal)
			if perr != nil {
				return nil, perr
			}
			// Result code 4 = sizeLimitExceeded (acceptable when caller specified positive sizeLimit)
			if code != 0 && !(code == 4 && sizeLimit > 0) {
				if diag != "" {
					return nil, fmt.Errorf("LDAP search failed (code %d): %s", code, diag)
				}
				return nil, fmt.Errorf("LDAP search failed (code %d)", code)
			}
			return entries, nil
		default:
			return nil, fmt.Errorf("unexpected LDAP search response tag 0x%02x", opTag)
		}
	}
}

func (c *ldapConn) readMessage() (msgID int, opTag byte, opVal []byte, err error) {
	tag, body, err := berReadTLV(c.r)
	if err != nil {
		return 0, 0, nil, err
	}
	if tag != 0x30 {
		return 0, 0, nil, fmt.Errorf("expected SEQUENCE (0x30), got 0x%02x", tag)
	}
	br := bytes.NewReader(body)
	idTag, idVal, err := berReadTLV(br)
	if err != nil || idTag != 0x02 {
		return 0, 0, nil, errors.New("invalid LDAP messageID")
	}
	msgID = berDecodeInt(idVal)
	opTag, opVal, err = berReadTLV(br)
	if err != nil {
		return 0, 0, nil, err
	}
	return msgID, opTag, opVal, nil
}

func parseLDAPResult(body []byte) (int, string, error) {
	br := bytes.NewReader(body)
	t1, v1, err := berReadTLV(br)
	if err != nil || t1 != 0x0a {
		return 0, "", errors.New("invalid LDAP resultCode")
	}
	code := berDecodeInt(v1)
	// matchedDN
	if _, _, err := berReadTLV(br); err != nil {
		return code, "", nil
	}
	// diagnosticMessage
	_, diagBytes, err := berReadTLV(br)
	if err != nil {
		return code, "", nil
	}
	return code, string(diagBytes), nil
}

func parseSearchEntry(body []byte) (ldapEntry, error) {
	br := bytes.NewReader(body)
	dnTag, dnBytes, err := berReadTLV(br)
	if err != nil || dnTag != 0x04 {
		return ldapEntry{}, errors.New("invalid SearchResultEntry DN")
	}
	attrListTag, attrListBytes, err := berReadTLV(br)
	if err != nil || attrListTag != 0x30 {
		return ldapEntry{}, errors.New("invalid SearchResultEntry attributes")
	}
	entry := ldapEntry{
		DN:    string(dnBytes),
		Attrs: make(map[string][]string),
	}
	ar := bytes.NewReader(attrListBytes)
	for ar.Len() > 0 {
		pTag, pBytes, err := berReadTLV(ar)
		if err != nil || pTag != 0x30 {
			break
		}
		pr := bytes.NewReader(pBytes)
		kTag, kBytes, err := berReadTLV(pr)
		if err != nil || kTag != 0x04 {
			continue
		}
		vSetTag, vSetBytes, err := berReadTLV(pr)
		if err != nil || vSetTag != 0x31 {
			continue
		}
		vr := bytes.NewReader(vSetBytes)
		var vals []string
		for vr.Len() > 0 {
			_, vb, verr := berReadTLV(vr)
			if verr != nil {
				break
			}
			vals = append(vals, string(vb))
		}
		entry.Attrs[string(kBytes)] = vals
	}
	return entry, nil
}

// --- BER Primitives ---

func berEncodeTLV(tag byte, content []byte) []byte {
	var buf bytes.Buffer
	buf.WriteByte(tag)
	n := len(content)
	if n < 0x80 {
		buf.WriteByte(byte(n))
	} else {
		var lenBytes []byte
		for tmp := n; tmp > 0; tmp >>= 8 {
			lenBytes = append([]byte{byte(tmp & 0xff)}, lenBytes...)
		}
		buf.WriteByte(0x80 | byte(len(lenBytes)))
		buf.Write(lenBytes)
	}
	buf.Write(content)
	return buf.Bytes()
}

func berEncodeSequence(items ...[]byte) []byte {
	return berEncodeTLV(0x30, concatBytes(items...))
}

func berEncodeInt(v int) []byte {
	return berEncodeTLV(0x02, encodeIntBytes(v))
}

func berEncodeEnumerated(v int) []byte {
	return berEncodeTLV(0x0a, encodeIntBytes(v))
}

func berEncodeBoolean(v bool) []byte {
	if v {
		return berEncodeTLV(0x01, []byte{0xff})
	}
	return berEncodeTLV(0x01, []byte{0x00})
}

func berEncodeOctetString(b []byte) []byte {
	return berEncodeTLV(0x04, b)
}

func encodeIntBytes(v int) []byte {
	if v == 0 {
		return []byte{0x00}
	}
	var out []byte
	for v > 0 {
		out = append([]byte{byte(v & 0xff)}, out...)
		v >>= 8
	}
	if out[0]&0x80 != 0 {
		out = append([]byte{0x00}, out...)
	}
	return out
}

func berDecodeInt(b []byte) int {
	v := 0
	for _, x := range b {
		v = (v << 8) | int(x)
	}
	return v
}

func berReadTLV(r io.Reader) (byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	tag := hdr[0]
	length := int(hdr[1])
	if length&0x80 != 0 {
		numBytes := length & 0x7f
		if numBytes == 0 || numBytes > 4 {
			return 0, nil, errors.New("unsupported BER length")
		}
		lb := make([]byte, numBytes)
		if _, err := io.ReadFull(r, lb); err != nil {
			return 0, nil, err
		}
		length = berDecodeInt(lb)
	}
	if length < 0 || length > 4<<20 {
		return 0, nil, errors.New("BER payload exceeds limit")
	}
	val := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(r, val); err != nil {
			return 0, nil, err
		}
	}
	return tag, val, nil
}

func concatBytes(parts ...[]byte) []byte {
	total := 0
	for _, p := range parts {
		total += len(p)
	}
	out := make([]byte, 0, total)
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

// --- RFC 4515 LDAP Filter Parser ---

func encodeLDAPFilter(raw string) ([]byte, error) {
	f := strings.TrimSpace(raw)
	if f == "" {
		f = "(objectClass=*)"
	}
	if !strings.HasPrefix(f, "(") || !strings.HasSuffix(f, ")") {
		f = "(" + f + ")"
	}
	der, pos, err := parseFilterAt(f, 0)
	if err != nil {
		return nil, err
	}
	if pos != len(f) {
		return nil, fmt.Errorf("unexpected trailing characters in filter at %d", pos)
	}
	return der, nil
}

func parseFilterAt(s string, pos int) ([]byte, int, error) {
	if pos >= len(s) || s[pos] != '(' {
		return nil, pos, fmt.Errorf("expected '(' at %d", pos)
	}
	pos++
	if pos >= len(s) {
		return nil, pos, errors.New("unexpected end of filter")
	}
	switch s[pos] {
	case '&', '|':
		op := s[pos]
		pos++
		var children []byte
		count := 0
		for pos < len(s) && s[pos] != ')' {
			child, nextPos, err := parseFilterAt(s, pos)
			if err != nil {
				return nil, nextPos, err
			}
			children = append(children, child...)
			pos = nextPos
			count++
		}
		if pos >= len(s) || s[pos] != ')' || count == 0 {
			return nil, pos, errors.New("malformed compound filter")
		}
		tag := byte(0xa0) // and [0]
		if op == '|' {
			tag = 0xa1 // or [1]
		}
		return berEncodeTLV(tag, children), pos + 1, nil
	case '!':
		pos++
		child, nextPos, err := parseFilterAt(s, pos)
		if err != nil {
			return nil, nextPos, err
		}
		if nextPos >= len(s) || s[nextPos] != ')' {
			return nil, nextPos, errors.New("expected ')' after NOT filter")
		}
		return berEncodeTLV(0xa2, child), nextPos + 1, nil
	default:
		end := strings.IndexByte(s[pos:], ')')
		if end < 0 {
			return nil, pos, errors.New("unclosed '(' in filter")
		}
		expr := s[pos : pos+end]
		der, err := encodeSimpleFilter(expr)
		if err != nil {
			return nil, pos, err
		}
		return der, pos + end + 1, nil
	}
}

func encodeSimpleFilter(expr string) ([]byte, error) {
	var attr, op, val string
	for _, candidate := range []string{">=", "<=", "~=", "="} {
		if idx := strings.Index(expr, candidate); idx > 0 {
			attr = strings.TrimSpace(expr[:idx])
			op = candidate
			val = expr[idx+len(candidate):]
			break
		}
	}
	if attr == "" {
		return nil, fmt.Errorf("invalid filter expression %q", expr)
	}
	if op == "=" && val == "*" {
		return berEncodeTLV(0x87, []byte(attr)), nil // present [7]
	}
	if op == "=" && strings.Contains(val, "*") {
		parts := strings.Split(val, "*")
		var subs []byte
		for i, p := range parts {
			if p == "" {
				continue
			}
			unesc := unescapeLDAPFilterVal(p)
			switch {
			case i == 0:
				subs = append(subs, berEncodeTLV(0x80, unesc)...) // initial
			case i == len(parts)-1:
				subs = append(subs, berEncodeTLV(0x82, unesc)...) // final
			default:
				subs = append(subs, berEncodeTLV(0x81, unesc)...) // any
			}
		}
		body := concatBytes(berEncodeOctetString([]byte(attr)), berEncodeTLV(0x30, subs))
		return berEncodeTLV(0xa4, body), nil // substrings [4]
	}
	body := concatBytes(
		berEncodeOctetString([]byte(attr)),
		berEncodeOctetString(unescapeLDAPFilterVal(val)),
	)
	switch op {
	case "=":
		return berEncodeTLV(0xa3, body), nil // equalityMatch [3]
	case ">=":
		return berEncodeTLV(0xa5, body), nil // greaterOrEqual [5]
	case "<=":
		return berEncodeTLV(0xa6, body), nil // lessOrEqual [6]
	case "~=":
		return berEncodeTLV(0xa8, body), nil // approxMatch [8]
	default:
		return nil, fmt.Errorf("unsupported filter operator %q", op)
	}
}

func unescapeLDAPFilterVal(s string) []byte {
	var out []byte
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+2 < len(s) {
			if v, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
				out = append(out, byte(v))
				i += 2
				continue
			}
		}
		out = append(out, s[i])
	}
	return out
}
