import type { XrayRoutingRule } from '../api';

export const OUTBOUND_PROTOCOL_OPTIONS = [
  { value: 'vless', label: 'VLESS (链式出站)' },
  { value: 'vmess', label: 'VMess (链式出站)' },
  { value: 'trojan', label: 'Trojan (链式出站)' },
  { value: 'shadowsocks', label: 'Shadowsocks (链式出站)' },
  { value: 'hysteria', label: 'Hysteria2 (链式出站)' },
  { value: 'socks', label: 'SOCKS5' },
  { value: 'http', label: 'HTTP' },
  { value: 'wireguard', label: 'WireGuard / WARP' },
  { value: 'freedom', label: 'Freedom (直连)' },
  { value: 'blackhole', label: 'Blackhole (拦截)' },
  { value: 'dns', label: 'DNS' },
  { value: 'loopback', label: 'Loopback' },
];

export const STRUCTURED_OUTBOUND_PROTOCOLS = new Set<string>(
  OUTBOUND_PROTOCOL_OPTIONS.map((o) => o.value),
);

export const OUTBOUND_DOMAIN_STRATEGIES = [
  'AsIs',
  'UseIP',
  'UseIPv4',
  'UseIPv6',
  'UseIPv4v6',
  'UseIPv6v4',
  'ForceIP',
  'ForceIPv4',
  'ForceIPv6',
  'ForceIPv4v6',
  'ForceIPv6v4',
];

export const ROUTING_DOMAIN_STRATEGIES = ['AsIs', 'IPIfNonMatch', 'IPOnDemand'];

export const ADDRESS_PORT_STRATEGY_OPTIONS = [
  'none',
  'SrvPortOnly',
  'SrvAddressOnly',
  'SrvPortAndAddress',
  'TxtPortOnly',
  'TxtAddressOnly',
  'TxtPortAndAddress',
];

export const TCP_CONGESTION_OPTIONS = ['bbr', 'cubic', 'reno'];

export const UTLS_FINGERPRINTS = [
  'chrome',
  'firefox',
  'safari',
  'ios',
  'android',
  'edge',
  '360',
  'qq',
  'random',
  'randomized',
];

export const SS_METHODS = [
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  'aes-256-gcm',
  'aes-128-gcm',
  'chacha20-ietf-poly1305',
];

export const IPS_OPTIONS = [
  { label: '私有 / 局域网 IP (geoip:private)', value: 'geoip:private' },
  { label: '🇨🇳 中国大陆 IP (geoip:cn)', value: 'geoip:cn' },
  { label: '🇺🇸 美国 IP (geoip:us)', value: 'geoip:us' },
  { label: '🇯🇵 日本 IP (geoip:jp)', value: 'geoip:jp' },
  { label: '🇷🇺 俄罗斯 IP (geoip:ru)', value: 'geoip:ru' },
  { label: '🇮🇷 伊朗 IP (geoip:ir)', value: 'geoip:ir' },
  { label: 'Cloudflare IP (geoip:cloudflare)', value: 'geoip:cloudflare' },
  { label: 'Telegram IP (geoip:telegram)', value: 'geoip:telegram' },
];

export const DOMAINS_OPTIONS = [
  { label: '🇨🇳 中国大陆域名 (geosite:cn)', value: 'geosite:cn' },
  { label: '.cn 后缀 (regexp:.*\\.cn$)', value: 'regexp:.*\\.cn$' },
  { label: '私有域名 (geosite:private)', value: 'geosite:private' },
  { label: 'Apple (geosite:apple)', value: 'geosite:apple' },
  { label: 'Google (geosite:google)', value: 'geosite:google' },
  { label: 'GitHub (geosite:github)', value: 'geosite:github' },
];

export const BLOCK_DOMAINS_OPTIONS = [
  { label: '广告拦截全部 (geosite:category-ads-all)', value: 'geosite:category-ads-all' },
  { label: '成人内容 +18 (geosite:category-porn)', value: 'geosite:category-porn' },
  { label: '🇨🇳 中国大陆域名 (geosite:cn)', value: 'geosite:cn' },
  { label: '.cn 后缀 (regexp:.*\\.cn$)', value: 'regexp:.*\\.cn$' },
  { label: '恶意域名 (geosite:malware)', value: 'geosite:malware' },
  { label: '钓鱼域名 (geosite:phishing)', value: 'geosite:phishing' },
];

export const SERVICES_OPTIONS = [
  { label: 'OpenAI / ChatGPT (geosite:openai)', value: 'geosite:openai' },
  { label: 'Google (geosite:google)', value: 'geosite:google' },
  { label: 'Netflix (geosite:netflix)', value: 'geosite:netflix' },
  { label: 'Disney+ (geosite:disney)', value: 'geosite:disney' },
  { label: 'YouTube (geosite:youtube)', value: 'geosite:youtube' },
  { label: 'Spotify (geosite:spotify)', value: 'geosite:spotify' },
  { label: 'Meta (geosite:meta)', value: 'geosite:meta' },
  { label: 'Apple (geosite:apple)', value: 'geosite:apple' },
  { label: 'Reddit (geosite:reddit)', value: 'geosite:reddit' },
  { label: 'Speedtest (geosite:speedtest)', value: 'geosite:speedtest' },
];

export const DNS_QUERY_STRATEGIES = ['UseIP', 'UseIPv4', 'UseIPv6', 'UseSystem'];

export const DNS_PRESETS: { name: string; tags: string[]; servers: string[] }[] = [
  {
    name: 'Cloudflare DNS',
    tags: ['UDP'],
    servers: ['1.1.1.1', '1.0.0.1', '2606:4700:4700::1111', '2606:4700:4700::1001'],
  },
  {
    name: 'Google DNS',
    tags: ['UDP'],
    servers: ['8.8.8.8', '8.8.4.4', '2001:4860:4860::8888', '2001:4860:4860::8844'],
  },
  {
    name: 'Cloudflare DoH',
    tags: ['DoH'],
    servers: ['https://cloudflare-dns.com/dns-query'],
  },
  {
    name: 'Google DoH',
    tags: ['DoH'],
    servers: ['https://dns.google/dns-query'],
  },
  {
    name: 'Quad9 Secure DoH',
    tags: ['DoH', 'Malware'],
    servers: ['https://dns.quad9.net/dns-query'],
  },
  {
    name: 'AdGuard DNS',
    tags: ['UDP', 'Ads'],
    servers: ['94.140.14.14', '94.140.15.15', '2a10:50c0::ad1:ff', '2a10:50c0::ad2:ff'],
  },
  {
    name: 'AdGuard DoH + DoQ',
    tags: ['DoH', 'DoQ', 'Ads'],
    servers: ['https://dns.adguard-dns.com/dns-query', 'quic+local://dns.adguard-dns.com'],
  },
  {
    name: 'Control D Ads DoH + DoQ',
    tags: ['DoH', 'DoQ', 'Ads'],
    servers: ['https://freedns.controld.com/p2', 'quic+local://p2.freedns.controld.com'],
  },
];

export interface RoutingRulePreset {
  key: string;
  label: string;
  rule: XrayRoutingRule;
}

export const ROUTING_RULE_PRESETS: RoutingRulePreset[] = [
  {
    key: 'block-private',
    label: '屏蔽私有 / 局域网 IP (geoip:private)',
    rule: { type: 'field', enabled: true, comment: '屏蔽私有IP', ip: ['geoip:private'], outboundTag: 'blocked' },
  },
  {
    key: 'block-ads',
    label: '屏蔽广告域名 (geosite:category-ads-all)',
    rule: { type: 'field', enabled: true, comment: '屏蔽广告', domain: ['geosite:category-ads-all'], outboundTag: 'blocked' },
  },
  {
    key: 'block-bt',
    label: '屏蔽 BT / PT 协议 (bittorrent)',
    rule: { type: 'field', enabled: true, comment: '屏蔽BT', protocol: ['bittorrent'], outboundTag: 'blocked' },
  },
  {
    key: 'block-smtp',
    label: '屏蔽邮件端口 (25,465,587)',
    rule: { type: 'field', enabled: true, comment: '屏蔽SMTP', port: '25,465,587', outboundTag: 'blocked' },
  },
  {
    key: 'block-quic',
    label: '屏蔽 QUIC (UDP 443)',
    rule: { type: 'field', enabled: true, comment: '屏蔽QUIC', network: 'udp', port: '443', outboundTag: 'blocked' },
  },
  {
    key: 'route-openai',
    label: 'OpenAI / ChatGPT 分流模板',
    rule: { type: 'field', enabled: true, comment: 'OpenAI分流', domain: ['geosite:openai'], outboundTag: 'direct' },
  },
  {
    key: 'route-cn',
    label: '国内域名与 IP 直连模板',
    rule: { type: 'field', enabled: true, comment: '国内直连', domain: ['geosite:cn'], ip: ['geoip:cn'], outboundTag: 'direct' },
  },
];
