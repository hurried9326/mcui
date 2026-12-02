import type { SingboxDnsConfig, SingboxRouteRule, SingboxRuleSet } from './types';

export const SINGBOX_OUTBOUND_PROTOCOLS = [
  { value: 'direct', label: 'direct (直连)' },
  { value: 'block', label: 'block (阻断)' },
  { value: 'vless', label: 'vless' },
  { value: 'vmess', label: 'vmess' },
  { value: 'trojan', label: 'trojan' },
  { value: 'shadowsocks', label: 'shadowsocks' },
  { value: 'hysteria2', label: 'hysteria2' },
  { value: 'tuic', label: 'tuic' },
  { value: 'anytls', label: 'anytls' },
  { value: 'socks', label: 'socks' },
  { value: 'http', label: 'http' },
];

export const SINGBOX_PROTOCOL_COLOR: Record<string, string> = {
  vless: 'blue',
  vmess: 'cyan',
  trojan: 'purple',
  shadowsocks: 'geekblue',
  hysteria2: 'magenta',
  tuic: 'volcano',
  anytls: 'lime',
  socks: 'gold',
  http: 'gold',
  wireguard: 'orange',
  urltest: 'processing',
  selector: 'processing',
  direct: 'green',
  block: 'red',
};

export const SINGBOX_TRANSPORTS = [
  { value: '', label: '默认 (TCP / 无传输层)' },
  { value: 'ws', label: 'WebSocket (ws)' },
  { value: 'grpc', label: 'gRPC (grpc)' },
  { value: 'httpupgrade', label: 'HTTPUpgrade (httpupgrade)' },
  { value: 'http', label: 'HTTP (http)' },
];

export const SINGBOX_FINGERPRINTS = [
  { value: 'chrome', label: 'chrome' },
  { value: 'firefox', label: 'firefox' },
  { value: 'safari', label: 'safari' },
  { value: 'ios', label: 'ios' },
  { value: 'android', label: 'android' },
  { value: 'edge', label: 'edge' },
  { value: 'random', label: 'random' },
];

export const SINGBOX_SS_METHODS = [
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  'aes-128-gcm',
  'aes-256-gcm',
  'chacha20-ietf-poly1305',
  'none',
].map((m) => ({ value: m, label: m }));

export const SINGBOX_RULE_ACTIONS = [
  { value: 'route', label: 'route (路由至出站)' },
  { value: 'reject', label: 'reject (拒绝连接)' },
  { value: 'sniff', label: 'sniff (协议嗅探)' },
  { value: 'hijack-dns', label: 'hijack-dns (劫持 DNS)' },
  { value: 'resolve', label: 'resolve (解析域名)' },
];

export const SINGBOX_DNS_STRATEGIES = [
  { value: '', label: '默认' },
  { value: 'prefer_ipv4', label: 'prefer_ipv4 (优先 IPv4)' },
  { value: 'prefer_ipv6', label: 'prefer_ipv6 (优先 IPv6)' },
  { value: 'ipv4_only', label: 'ipv4_only (仅 IPv4)' },
  { value: 'ipv6_only', label: 'ipv6_only (仅 IPv6)' },
];

export const SINGBOX_DNS_SERVER_TYPES = [
  { value: 'local', label: 'local (系统本地 DNS)' },
  { value: 'udp', label: 'udp (UDP DNS)' },
  { value: 'tcp', label: 'tcp (TCP DNS)' },
  { value: 'tls', label: 'tls (DoT)' },
  { value: 'https', label: 'https (DoH)' },
  { value: 'quic', label: 'quic (DoQ)' },
  { value: 'h3', label: 'h3 (DoH3)' },
  { value: 'fakeip', label: 'fakeip' },
  { value: 'hosts', label: 'hosts' },
  { value: 'dhcp', label: 'dhcp' },
];

export const SINGBOX_RULE_PRESETS: {
  key: string;
  label: string;
  rule: SingboxRouteRule;
  requiredRuleSet?: SingboxRuleSet;
}[] = [
  {
    key: 'sniff',
    label: '协议嗅探 (sniff)',
    rule: { action: 'sniff' },
  },
  {
    key: 'hijack-dns',
    label: '劫持 DNS (hijack-dns)',
    rule: { protocol: ['dns'], action: 'hijack-dns' },
  },
  {
    key: 'block-bt',
    label: '拦截 BitTorrent',
    rule: { protocol: ['bittorrent'], action: 'reject' },
  },
  {
    key: 'block-private',
    label: '拦截私有 IP (防内网穿透)',
    rule: { ip_is_private: true, action: 'reject' },
  },
  {
    key: 'block-ads',
    label: '拦截广告 (SRS)',
    rule: { rule_set: ['geosite-category-ads-all'], action: 'reject' },
    requiredRuleSet: {
      tag: 'geosite-category-ads-all',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-category-ads-all.srs',
      update_interval: '1d',
    },
  },
  {
    key: 'direct-cn',
    label: '中国域名与 IP 直连 (SRS)',
    rule: { rule_set: ['geosite-cn', 'geoip-cn'], action: 'route', outbound: 'direct' },
    requiredRuleSet: {
      tag: 'geosite-cn',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs',
      update_interval: '1d',
    },
  },
];

export const SINGBOX_SRS_PRESETS: { label: string; ruleSet: SingboxRuleSet }[] = [
  {
    label: 'geosite-cn (中国域名)',
    ruleSet: {
      tag: 'geosite-cn',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs',
      update_interval: '1d',
    },
  },
  {
    label: 'geoip-cn (中国 IP)',
    ruleSet: {
      tag: 'geoip-cn',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs',
      update_interval: '1d',
    },
  },
  {
    label: 'geosite-category-ads-all (广告拦截)',
    ruleSet: {
      tag: 'geosite-category-ads-all',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-category-ads-all.srs',
      update_interval: '1d',
    },
  },
  {
    label: 'geosite-openai (OpenAI)',
    ruleSet: {
      tag: 'geosite-openai',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-openai.srs',
      update_interval: '1d',
    },
  },
  {
    label: 'geosite-youtube (YouTube)',
    ruleSet: {
      tag: 'geosite-youtube',
      type: 'remote',
      format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-youtube.srs',
      update_interval: '1d',
    },
  },
];

export const SINGBOX_DNS_PRESETS: { label: string; config: SingboxDnsConfig }[] = [
  {
    label: '系统本地 DNS (默认)',
    config: {
      servers: [{ type: 'local', tag: 'local' }],
      final: 'local',
    },
  },
  {
    label: 'Cloudflare + Google DoH',
    config: {
      servers: [
        { tag: 'cf-doh', type: 'https', server: '1.1.1.1', server_port: 443 },
        { tag: 'google-doh', type: 'https', server: '8.8.8.8', server_port: 443 },
        { tag: 'local', type: 'local' },
      ],
      final: 'cf-doh',
      strategy: 'prefer_ipv4',
    },
  },
  {
    label: '纯 IPv4 优先 (1.1.1.1 UDP)',
    config: {
      servers: [
        { tag: 'dns-1111', type: 'udp', server: '1.1.1.1', server_port: 53 },
        { tag: 'local', type: 'local' },
      ],
      final: 'dns-1111',
      strategy: 'ipv4_only',
    },
  },
];
