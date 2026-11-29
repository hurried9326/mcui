import type {
  XrayDnsConfig,
  XrayFakeDnsEntry,
  XrayOutbound,
  XrayRoutingConfig,
} from '../api';

export interface XrayTemplateState {
  outbounds: XrayOutbound[];
  routing: XrayRoutingConfig;
  dns?: XrayDnsConfig;
  fakedns?: XrayFakeDnsEntry[];
  observatory?: Record<string, any>;
  burstObservatory?: Record<string, any>;
  reverse?: Record<string, any>;
}

export interface FreedomNoiseItem {
  type: 'rand' | 'base64' | 'str' | 'hex';
  packet: string;
  delay: string;
  applyTo: 'ip' | 'ipv4' | 'ipv6';
}

export interface WireguardPeerItem {
  publicKey: string;
  preSharedKey?: string;
  endpoint: string;
  allowedIPs?: string[];
  keepAlive?: number;
}

export interface OutboundFormValues {
  tag: string;
  protocol: string;
  sendThrough?: string;
  targetStrategy?: string;
  // Freedom
  freedomDomainStrategy?: string;
  freedomRedirect?: string;
  freedomUserLevel?: number;
  freedomProxyProtocol?: number;
  freedomFragmentEnabled?: boolean;
  freedomFragmentPackets?: string;
  freedomFragmentLength?: string;
  freedomFragmentInterval?: string;
  freedomFragmentMaxSplit?: string;
  freedomNoises?: FreedomNoiseItem[];
  // Blackhole
  blackholeResponseType?: 'none' | 'http';
  // Server-based protocols
  address?: string;
  port?: number;
  uuid?: string;
  flow?: string;
  vlessEncryption?: string;
  vlessReverseTag?: string;
  vlessTestpre?: number;
  vmessSecurity?: string;
  password?: string;
  username?: string;
  httpHeadersJson?: string;
  ssMethod?: string;
  ssUot?: boolean;
  ssUotVersion?: number;
  // StreamSettings
  network?: string;
  security?: string;
  tcpHeaderType?: 'none' | 'http';
  tcpHttpPath?: string;
  tcpHttpHost?: string;
  kcpMtu?: number;
  kcpTti?: number;
  kcpUplinkCapacity?: number;
  kcpDownlinkCapacity?: number;
  kcpCongestion?: boolean;
  wsPath?: string;
  wsHost?: string;
  grpcServiceName?: string;
  grpcAuthority?: string;
  grpcMultiMode?: boolean;
  xhttpPath?: string;
  xhttpHost?: string;
  xhttpMode?: string;
  xhttpExtraJson?: string;
  httpupgradePath?: string;
  httpupgradeHost?: string;
  hysteriaAuth?: string;
  hysteriaUdpIdleTimeout?: number;
  // Security TLS
  tlsServerName?: string;
  tlsFingerprint?: string;
  tlsAlpn?: string[];
  tlsEchConfigList?: string;
  tlsVerifyPeerCertByName?: string;
  tlsPinnedPeerCertSha256?: string;
  tlsAllowInsecure?: boolean;
  // Security REALITY
  realityServerName?: string;
  realityFingerprint?: string;
  realityPublicKey?: string;
  realityShortId?: string;
  realitySpiderX?: string;
  realityMldsa65Verify?: string;
  // Sockopt (3x-ui parity)
  sockoptEnabled?: boolean;
  dialerProxy?: string;
  sockoptDomainStrategy?: string;
  sockoptAddressPortStrategy?: string;
  sockoptTcpFastOpen?: boolean;
  sockoptTcpMptcp?: boolean;
  sockoptPenetrate?: boolean;
  sockoptTcpKeepAliveInterval?: number;
  sockoptTcpKeepAliveIdle?: number;
  sockoptTcpUserTimeout?: number;
  sockoptTcpCongestion?: string;
  sockoptMark?: number;
  sockoptInterface?: string;
  sockoptTproxy?: string;
  sockoptHappyEyeballsEnabled?: boolean;
  sockoptHeTryDelayMs?: number;
  sockoptHePrioritizeIPv6?: boolean;
  sockoptHeInterleave?: number;
  sockoptHeMaxConcurrentTry?: number;
  // WireGuard
  wgSecretKey?: string;
  wgAddress?: string;
  wgMtu?: number;
  wgReserved?: string;
  wgRemoteDNS?: string;
  wgNoKernelTun?: boolean;
  wgPeers?: WireguardPeerItem[];
  // DNS outbound
  dnsNetwork?: string;
  dnsAddress?: string;
  dnsPort?: number;
  dnsUserLevel?: number;
  dnsNonIPQuery?: string;
  // Loopback
  loopbackInboundTag?: string;
  // Mux
  muxEnabled?: boolean;
  muxConcurrency?: number;
  muxXudpConcurrency?: number;
  muxXudpProxyUDP443?: string;
  // Raw JSON fallback
  rawOutboundJson?: string;
}
