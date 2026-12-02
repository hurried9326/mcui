package sub

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
)

type Service struct {
	db *gorm.DB
}

func NewService(gdb *gorm.DB) *Service {
	return &Service{db: gdb}
}

type ShareLinkItem struct {
	CoreType      proto.CoreType     `json:"coreType"`
	NodeID        uint               `json:"nodeId"`
	NodeName      string             `json:"nodeName"`
	InboundID     uint               `json:"inboundId"`
	InboundRemark string             `json:"inboundRemark"`
	Protocol      proto.ProtocolType `json:"protocol"`
	Port          int                `json:"port"`
	Link          string             `json:"link"`
	ClashConfig   string             `json:"clashConfig,omitempty"`
}

type SubscriptionBundle struct {
	Client       model.Client     `json:"client"`
	Links        []string         `json:"links"`
	LinkItems    []ShareLinkItem  `json:"linkItems"`
	RawB64       string           `json:"rawBase64"`
	SingboxItems []map[string]any `json:"-"`
}

func (s *Service) BuildBySubID(subID string, appendNode ...bool) (*SubscriptionBundle, error) {
	var cl model.Client
	if err := s.db.Where("sub_id = ?", strings.TrimSpace(subID)).First(&cl).Error; err != nil {
		return nil, err
	}

	bundle := &SubscriptionBundle{
		Client:    cl,
		Links:     []string{},
		LinkItems: []ShareLinkItem{},
	}
	now := time.Now().UnixMilli()
	if !cl.Enable || (cl.TotalBytes > 0 && cl.Up+cl.Down >= cl.TotalBytes) || (cl.ExpiryTime > 0 && now >= cl.ExpiryTime) {
		return bundle, nil
	}

	var links []model.ClientInbound
	if err := s.db.Where("client_id = ?", cl.ID).Order("inbound_id ASC").Find(&links).Error; err != nil {
		return nil, err
	}
	if len(links) == 0 {
		return bundle, nil
	}

	ibIDs := make([]uint, len(links))
	flowByInbound := make(map[uint]string, len(links))
	for i, lk := range links {
		ibIDs[i] = lk.InboundID
		flowByInbound[lk.InboundID] = lk.FlowOverride
	}

	var inbounds []model.Inbound
	if err := s.db.Where("id IN ? AND enable = ?", ibIDs, true).Order("id ASC").Find(&inbounds).Error; err != nil {
		return nil, err
	}
	if len(inbounds) == 0 {
		return bundle, nil
	}

	var nodes []model.Node
	_ = s.db.Where("enabled = ?", true).Find(&nodes).Error
	nodeMap := make(map[uint]model.Node, len(nodes))
	for _, n := range nodes {
		nodeMap[n.ID] = n
	}

	remarkCounts := make(map[string]int)
	for _, ib := range inbounds {
		if _, ok := nodeMap[ib.NodeID]; ok {
			remarkCounts[ib.Remark]++
		}
	}
	usedNames := map[string]bool{"proxy": true, "auto": true, "direct": true}
	for _, ib := range inbounds {
		node, ok := nodeMap[ib.NodeID]
		if !ok {
			continue
		}
		family := ib.ConnectIPFamily
		if family == "" {
			family = "ipv4"
		}
		host := resolveNodeHost(node, family)
		if host == "" {
			continue
		}
		flow := cl.Flow
		if ov := flowByInbound[ib.ID]; ov != "" {
			flow = ov
		}
		remark := fmt.Sprintf("%s-%s", ib.Remark, cl.Email)
		if family == "ipv6" {
			remark = fmt.Sprintf("[IPv6] %s-%s-%s", node.Name, ib.Remark, cl.Email)
		}
		if len(appendNode) > 0 && appendNode[0] && remarkCounts[ib.Remark] > 1 {
			remark += " - " + node.Name
		}
		base := remark
		for suffix := 0; usedNames[remark] || usedNames[remark+" (ShadowTLS)"]; suffix++ {
			remark = fmt.Sprintf("%s [%d-%d]", base, ib.ID, suffix)
		}
		usedNames[remark] = true
		usedNames[remark+" (ShadowTLS)"] = true
		if uri := buildShareLink(ib, cl, host, flow, remark); uri != "" {
			clashCfg := buildClashConfig(ib, cl, host, flow, remark)
			bundle.Links = append(bundle.Links, uri)
			bundle.LinkItems = append(bundle.LinkItems, ShareLinkItem{
				CoreType:      ib.CoreType,
				NodeID:        node.ID,
				NodeName:      node.Name,
				InboundID:     ib.ID,
				InboundRemark: ib.Remark,
				Protocol:      ib.Protocol,
				Port:          ib.Port,
				Link:          uri,
				ClashConfig:   clashCfg,
			})
			bundle.SingboxItems = append(bundle.SingboxItems, buildSingboxOutbounds(ib, cl, host, flow, remark)...)
		}
	}

	joined := strings.Join(bundle.Links, "\n")
	bundle.RawB64 = base64.StdEncoding.EncodeToString([]byte(joined))
	return bundle, nil
}

func resolveNodeHost(n model.Node, family string) string {
	if host := strings.TrimSpace(n.PublicHost); host != "" {
		ip := net.ParseIP(strings.Trim(host, "[]"))
		if ip == nil {
			return host
		}
		if family == "ipv4" && ip.To4() != nil {
			return ip.String()
		}
		if family == "ipv6" && ip.To4() == nil {
			return "[" + ip.String() + "]"
		}
	}
	if family == "ipv6" {
		if ip := net.ParseIP(strings.Trim(strings.TrimSpace(n.PublicIPv6), "[]")); ip != nil && ip.To4() == nil {
			return "[" + ip.String() + "]"
		}
		return ""
	}
	if ip := net.ParseIP(strings.TrimSpace(n.PublicIPv4)); ip != nil && ip.To4() != nil {
		return ip.String()
	}
	return ""
}

func buildShareLink(ib model.Inbound, cl model.Client, host, flow, remark string) string {
	var stream map[string]any
	_ = json.Unmarshal([]byte(ib.StreamSettings), &stream)
	var settings map[string]any
	_ = json.Unmarshal([]byte(ib.Settings), &settings)

	network := strField(stream, "network", "tcp")
	security := strField(stream, "security", "none")

	switch ib.Protocol {
	case proto.ProtocolMieru:
		q := url.Values{}
		port := strField(settings, "portRange", fmt.Sprint(ib.Port))
		q.Set("port", port)
		q.Set("protocol", strings.ToUpper(network))
		q.Set("profile", remark)
		if mtu, ok := settings["mtu"].(float64); ok && mtu > 0 {
			q.Set("mtu", fmt.Sprint(int(mtu)))
		}
		if v := strField(settings, "multiplexing", ""); v != "" {
			q.Set("multiplexing", v)
		}
		if v := strField(settings, "handshakeMode", ""); v != "" {
			q.Set("handshake-mode", v)
		}
		if v := strField(settings, "clientTrafficPattern", ""); v != "" {
			q.Set("traffic-pattern", v)
		}
		u := url.URL{Scheme: "mierus", User: url.UserPassword(cl.Email, cl.Password), Host: host, RawQuery: q.Encode(), Fragment: remark}
		return u.String()
	case proto.ProtocolVLESS:
		q := url.Values{}
		q.Set("type", network)
		q.Set("encryption", strField(settings, "encryption", "none"))
		q.Set("security", security)
		if flow != "" {
			q.Set("flow", flow)
		}
		applyStreamQuery(q, network, security, stream)
		return fmt.Sprintf("vless://%s@%s:%d?%s#%s",
			url.PathEscape(cl.UUID), host, ib.Port, q.Encode(), url.PathEscape(remark))

	case proto.ProtocolTrojan:
		pwd := cl.Password
		if pwd == "" {
			pwd = cl.UUID
		}
		q := url.Values{}
		q.Set("type", network)
		q.Set("security", security)
		applyStreamQuery(q, network, security, stream)
		return fmt.Sprintf("trojan://%s@%s:%d?%s#%s",
			url.PathEscape(pwd), host, ib.Port, q.Encode(), url.PathEscape(remark))

	case proto.ProtocolVMess:
		vmessObj := map[string]any{
			"v":    "2",
			"ps":   remark,
			"add":  strings.Trim(host, "[]"),
			"port": fmt.Sprintf("%d", ib.Port),
			"id":   cl.UUID,
			"aid":  "0",
			"scy":  "auto",
			"net":  network,
			"type": "none",
			"tls":  "",
		}
		if security == "tls" {
			vmessObj["tls"] = "tls"
			if tlsMap, ok := stream["tlsSettings"].(map[string]any); ok {
				if sni := strField(tlsMap, "serverName", ""); sni != "" {
					vmessObj["sni"] = sni
				}
			}
		}
		if network == "ws" {
			if wsMap, ok := stream["wsSettings"].(map[string]any); ok {
				vmessObj["path"] = strField(wsMap, "path", "/")
				if headers, ok := wsMap["headers"].(map[string]any); ok {
					vmessObj["host"] = strField(headers, "Host", "")
				}
			}
		}
		raw, _ := json.Marshal(vmessObj)
		return "vmess://" + base64.StdEncoding.EncodeToString(raw)

	case proto.ProtocolHysteria2:
		pwd := cl.Password
		if pwd == "" {
			pwd = cl.UUID
		}
		q := url.Values{}
		if sni := tlsSNI(stream); sni != "" {
			q.Set("sni", sni)
		}
		if tlsInsecure(stream) {
			q.Set("insecure", "1")
		}
		obfsType := strField(settings, "obfsType", "")
		obfsPwd := strField(settings, "obfsPassword", "")
		if obfsMap, ok := settings["obfs"].(map[string]any); ok {
			if obfsType == "" {
				obfsType = strField(obfsMap, "type", "")
			}
			if obfsPwd == "" {
				obfsPwd = strField(obfsMap, "password", "")
			}
		}
		if obfsType != "" {
			q.Set("obfs", obfsType)
			if obfsPwd != "" {
				q.Set("obfs-password", obfsPwd)
			}
		}
		if mport := strField(settings, "hopPorts", ""); mport != "" {
			q.Set("mport", mport)
		}
		u := url.URL{
			Scheme:   "hysteria2",
			User:     url.User(pwd),
			Host:     fmt.Sprintf("%s:%d", host, ib.Port),
			Path:     "/",
			RawQuery: q.Encode(),
			Fragment: remark,
		}
		return u.String()

	case proto.ProtocolTUIC:
		pwd := cl.Password
		if pwd == "" {
			pwd = cl.UUID
		}
		q := url.Values{}
		q.Set("congestion_control", strField(settings, "congestionControl", strField(settings, "congestion_control", "bbr")))
		q.Set("udp_relay_mode", strField(settings, "udpRelayMode", strField(settings, "udp_relay_mode", "native")))
		alpn := tlsFirstALPN(stream)
		if alpn == "" {
			alpn = "h3"
		}
		q.Set("alpn", alpn)
		if sni := tlsSNI(stream); sni != "" {
			q.Set("sni", sni)
		}
		if tlsInsecure(stream) {
			q.Set("allow_insecure", "1")
		}
		u := url.URL{
			Scheme:   "tuic",
			User:     url.UserPassword(cl.UUID, pwd),
			Host:     fmt.Sprintf("%s:%d", host, ib.Port),
			Path:     "/",
			RawQuery: q.Encode(),
			Fragment: remark,
		}
		return u.String()

	case proto.ProtocolAnyTLS:
		pwd := cl.Password
		if pwd == "" {
			pwd = cl.UUID
		}
		q := url.Values{}
		if sni := tlsSNI(stream); sni != "" {
			q.Set("sni", sni)
		}
		if tlsInsecure(stream) {
			q.Set("insecure", "1")
		}
		u := url.URL{
			Scheme:   "anytls",
			User:     url.User(pwd),
			Host:     fmt.Sprintf("%s:%d", host, ib.Port),
			Path:     "/",
			RawQuery: q.Encode(),
			Fragment: remark,
		}
		return u.String()

	case proto.ProtocolNaive:
		pwd := cl.Password
		if pwd == "" {
			pwd = cl.UUID
		}
		u := url.URL{
			Scheme:   "naive+https",
			User:     url.UserPassword(cl.Email, pwd),
			Host:     fmt.Sprintf("%s:%d", host, ib.Port),
			Fragment: remark,
		}
		return u.String()

	case proto.ProtocolShadowsocks:
		method := strField(settings, "method", "chacha20-ietf-poly1305")
		pwd := cl.Password
		if pwd == "" {
			pwd = cl.UUID
		}
		pluginQuery := ""
		if strings.EqualFold(security, "shadowtls") {
			stMap := shadowtlsMap(settings, stream)
			stHost := strField(stMap, "handshakeServer", strField(stMap, "server", "gateway.icloud.com"))
			pluginVal := fmt.Sprintf("shadow-tls;host=%s;password=%s;version=3", stHost, pwd)
			q := url.Values{}
			q.Set("plugin", pluginVal)
			pluginQuery = "?" + q.Encode()
		}
		if strings.HasPrefix(method, "2022-blake3-") {
			serverKey := strField(settings, "password", "")
			if serverKey == "" {
				return ""
			}
			if method == "2022-blake3-chacha20-poly1305" {
				pwd = serverKey
			} else {
				pwd = serverKey + ":" + crypto.Shadowsocks2022UserKey(method, pwd)
			}
			return fmt.Sprintf("ss://%s:%s@%s:%d%s#%s", url.QueryEscape(method), url.QueryEscape(pwd), host, ib.Port, pluginQuery, url.PathEscape(remark))
		}
		if serverPwd := strField(settings, "password", ""); serverPwd != "" && ib.CoreType == proto.CoreSingbox {
			pwd = serverPwd
		}
		cred := base64.RawURLEncoding.EncodeToString([]byte(method + ":" + pwd))
		return fmt.Sprintf("ss://%s@%s:%d%s#%s", cred, host, ib.Port, pluginQuery, url.PathEscape(remark))
	}
	return ""
}

func applyStreamQuery(q url.Values, network, security string, stream map[string]any) {
	switch network {
	case "ws":
		if wsMap, ok := stream["wsSettings"].(map[string]any); ok {
			if p := strField(wsMap, "path", ""); p != "" {
				q.Set("path", p)
			}
			if h := strField(wsMap, "host", ""); h != "" {
				q.Set("host", h)
			} else if hdrs, ok := wsMap["headers"].(map[string]any); ok {
				if hh := strField(hdrs, "Host", ""); hh != "" {
					q.Set("host", hh)
				}
			}
		}
	case "grpc":
		if gMap, ok := stream["grpcSettings"].(map[string]any); ok {
			if sn := strField(gMap, "serviceName", ""); sn != "" {
				q.Set("serviceName", sn)
			}
		}
	case "xhttp":
		if xMap, ok := stream["xhttpSettings"].(map[string]any); ok {
			if p := strField(xMap, "path", ""); p != "" {
				q.Set("path", p)
			}
			if h := strField(xMap, "host", ""); h != "" {
				q.Set("host", h)
			}
			if m := strField(xMap, "mode", ""); m != "" {
				q.Set("mode", m)
			}
		}
	case "httpupgrade":
		if huMap, ok := stream["httpupgradeSettings"].(map[string]any); ok {
			if p := strField(huMap, "path", ""); p != "" {
				q.Set("path", p)
			}
			if h := strField(huMap, "host", ""); h != "" {
				q.Set("host", h)
			}
		}
	}

	switch security {
	case "tls":
		if tlsMap, ok := stream["tlsSettings"].(map[string]any); ok {
			if sni := strField(tlsMap, "serverName", ""); sni != "" {
				q.Set("sni", sni)
			}
			if fp := strField(tlsMap, "fingerprint", ""); fp != "" {
				q.Set("fp", fp)
			}
		}
	case "reality":
		if rMap, ok := stream["realitySettings"].(map[string]any); ok {
			if pbk := strField(rMap, "publicKey", ""); pbk != "" {
				q.Set("pbk", pbk)
			}
			if sni := strField(rMap, "serverName", ""); sni != "" {
				q.Set("sni", sni)
			} else if names, ok := rMap["serverNames"].([]any); ok && len(names) > 0 {
				if first, ok := names[0].(string); ok && first != "" {
					q.Set("sni", first)
				}
			}
			if sid := strField(rMap, "shortId", ""); sid != "" {
				q.Set("sid", sid)
			} else if sids, ok := rMap["shortIds"].([]any); ok && len(sids) > 0 {
				if first, ok := sids[0].(string); ok {
					q.Set("sid", first)
				}
			}
			fp := strField(rMap, "fingerprint", "chrome")
			q.Set("fp", fp)
			if spx := strField(rMap, "spiderX", ""); spx != "" {
				q.Set("spx", spx)
			}
		}
	}
}

func strField(m map[string]any, key, fallback string) string {
	if m == nil {
		return fallback
	}
	if v, ok := m[key].(string); ok && v != "" {
		return v
	}
	return fallback
}

func tlsSNI(stream map[string]any) string {
	if tlsMap, ok := stream["tlsSettings"].(map[string]any); ok {
		return strField(tlsMap, "serverName", strField(tlsMap, "server_name", ""))
	}
	return ""
}

func tlsInsecure(stream map[string]any) bool {
	if tlsMap, ok := stream["tlsSettings"].(map[string]any); ok {
		if v, ok := tlsMap["insecure"].(bool); ok && v {
			return true
		}
		if v, ok := tlsMap["selfSigned"].(bool); ok && v {
			return true
		}
		if v, ok := tlsMap["self_signed"].(bool); ok && v {
			return true
		}
	}
	return false
}

func tlsFirstALPN(stream map[string]any) string {
	if tlsMap, ok := stream["tlsSettings"].(map[string]any); ok {
		if list, ok := tlsMap["alpn"].([]any); ok && len(list) > 0 {
			if s, ok := list[0].(string); ok {
				return s
			}
		}
	}
	return ""
}

func shadowtlsMap(settings, stream map[string]any) map[string]any {
	if stMap, ok := stream["shadowtlsSettings"].(map[string]any); ok && stMap != nil {
		return stMap
	}
	if stMap, ok := settings["shadowtls"].(map[string]any); ok && stMap != nil {
		return stMap
	}
	return nil
}
