import type { XrayOutbound, XrayRoutingRule } from './api';

export type OutboundProtocol =
  | 'freedom'
  | 'blackhole'
  | 'vless'
  | 'vmess'
  | 'trojan'
  | 'shadowsocks'
  | 'wireguard'
  | 'socks'
  | 'http'
  | 'dns'
  | 'loopback';

export const OUTBOUND_PROTOCOL_OPTIONS: { value: OutboundProtocol; label: string }[] = [
  { value: 'freedom', label: 'Freedom (直连)' },
  { value: 'blackhole', label: 'Blackhole (拦截)' },
  { value: 'vless', label: 'VLESS (链式出站)' },
  { value: 'vmess', label: 'VMess (链式出站)' },
  { value: 'trojan', label: 'Trojan (链式出站)' },
  { value: 'shadowsocks', label: 'Shadowsocks (链式出站)' },
  { value: 'wireguard', label: 'WireGuard / WARP' },
  { value: 'socks', label: 'SOCKS5' },
  { value: 'http', label: 'HTTP' },
  { value: 'dns', label: 'DNS' },
  { value: 'loopback', label: 'Loopback' },
];

export const STRUCTURED_OUTBOUND_PROTOCOLS = new Set<string>(OUTBOUND_PROTOCOL_OPTIONS.map((o) => o.value));

export const FREEDOM_DOMAIN_STRATEGIES = [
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

export interface OutboundFormValues {
  tag: string;
  protocol: string;
  sendThrough?: string;
  dialerProxy?: string;
  tcpFastOpen?: boolean;
  // Freedom
  freedomDomainStrategy?: string;
  freedomRedirect?: string;
  freedomFragmentEnabled?: boolean;
  freedomFragmentPackets?: string;
  freedomFragmentLength?: string;
  freedomFragmentInterval?: string;
  // Blackhole
  blackholeResponseType?: 'none' | 'http';
  // Proxy common (vless/vmess/trojan/ss/socks/http)
  address?: string;
  port?: number;
  uuid?: string;
  flow?: string;
  vlessEncryption?: string;
  vmessSecurity?: string;
  password?: string;
  username?: string;
  ssMethod?: string;
  ssUot?: boolean;
  ssUotVersion?: number;
  // StreamSettings (vless/vmess/trojan/ss/socks/http)
  network?: string;
  security?: string;
  wsPath?: string;
  wsHost?: string;
  grpcServiceName?: string;
  grpcAuthority?: string;
  xhttpPath?: string;
  xhttpHost?: string;
  xhttpMode?: string;
  httpupgradePath?: string;
  httpupgradeHost?: string;
  tlsServerName?: string;
  tlsFingerprint?: string;
  tlsAlpn?: string[];
  tlsAllowInsecure?: boolean;
  realityServerName?: string;
  realityFingerprint?: string;
  realityPublicKey?: string;
  realityShortId?: string;
  realitySpiderX?: string;
  // WireGuard
  wgSecretKey?: string;
  wgAddress?: string[];
  wgMtu?: number;
  wgReserved?: string;
  wgWorkers?: number;
  wgDomainStrategy?: string;
  wgPeerPublicKey?: string;
  wgPeerPsk?: string;
  wgPeerEndpoint?: string;
  wgPeerAllowedIPs?: string[];
  wgPeerKeepAlive?: number;
  // DNS
  dnsNetwork?: string;
  dnsAddress?: string;
  dnsPort?: number;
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

export function extractOutboundFormValues(ob: XrayOutbound): OutboundFormValues {
  const s = ob.settings || {};
  const st = ob.streamSettings || {};
  const sockopt = st.sockopt || {};
  const mux = ob.mux || {};
  const proto = (ob.protocol || 'freedom').toLowerCase();

  const base: OutboundFormValues = {
    tag: ob.tag || '',
    protocol: proto,
    sendThrough: ob.sendThrough || '',
    dialerProxy: sockopt.dialerProxy || '',
    tcpFastOpen: sockopt.tcpFastOpen,
    muxEnabled: Boolean(mux.enabled),
    muxConcurrency: mux.concurrency ?? 8,
    muxXudpConcurrency: mux.xudpConcurrency ?? 16,
    muxXudpProxyUDP443: mux.xudpProxyUDP443 || 'reject',
    network: (st.network || 'tcp').toLowerCase(),
    security: (st.security || 'none').toLowerCase(),
    wsPath: st.wsSettings?.path || '',
    wsHost: st.wsSettings?.headers?.Host || st.wsSettings?.host || '',
    grpcServiceName: st.grpcSettings?.serviceName || '',
    grpcAuthority: st.grpcSettings?.authority || '',
    xhttpPath: st.xhttpSettings?.path || '',
    xhttpHost: st.xhttpSettings?.host || '',
    xhttpMode: st.xhttpSettings?.mode || 'auto',
    httpupgradePath: st.httpupgradeSettings?.path || '',
    httpupgradeHost: st.httpupgradeSettings?.host || '',
    tlsServerName: st.tlsSettings?.serverName || '',
    tlsFingerprint: st.tlsSettings?.fingerprint || '',
    tlsAlpn: Array.isArray(st.tlsSettings?.alpn) ? st.tlsSettings.alpn : undefined,
    tlsAllowInsecure: Boolean(st.tlsSettings?.allowInsecure),
    realityServerName: st.realitySettings?.serverName || '',
    realityFingerprint: st.realitySettings?.fingerprint || 'chrome',
    realityPublicKey: st.realitySettings?.publicKey || '',
    realityShortId: st.realitySettings?.shortId || '',
    realitySpiderX: st.realitySettings?.spiderX || '/',
    rawOutboundJson: JSON.stringify(ob, null, 2),
  };

  if (proto === 'freedom') {
    base.freedomDomainStrategy = s.domainStrategy || 'AsIs';
    base.freedomRedirect = s.redirect || '';
    base.freedomFragmentEnabled = Boolean(s.fragment && (s.fragment.packets || s.fragment.length || s.fragment.interval));
    base.freedomFragmentPackets = s.fragment?.packets || 'tlshello';
    base.freedomFragmentLength = s.fragment?.length || '100-200';
    base.freedomFragmentInterval = s.fragment?.interval || '10-20';
  } else if (proto === 'blackhole') {
    base.blackholeResponseType = s.response?.type === 'http' ? 'http' : 'none';
  } else if (proto === 'vless') {
    const vnext = s.vnext?.[0] || {};
    const user = vnext.users?.[0] || {};
    base.address = vnext.address || '';
    base.port = vnext.port ?? 443;
    base.uuid = user.id || '';
    base.flow = user.flow || '';
    base.vlessEncryption = user.encryption || 'none';
  } else if (proto === 'vmess') {
    const vnext = s.vnext?.[0] || {};
    const user = vnext.users?.[0] || {};
    base.address = vnext.address || '';
    base.port = vnext.port ?? 443;
    base.uuid = user.id || '';
    base.vmessSecurity = user.security || 'auto';
  } else if (proto === 'trojan') {
    const srv = s.servers?.[0] || {};
    base.address = srv.address || '';
    base.port = srv.port ?? 443;
    base.password = srv.password || '';
  } else if (proto === 'shadowsocks') {
    const srv = s.servers?.[0] || {};
    base.address = srv.address || '';
    base.port = srv.port ?? 8388;
    base.ssMethod = srv.method || '2022-blake3-aes-128-gcm';
    base.password = srv.password || '';
    base.ssUot = Boolean(srv.uot);
    base.ssUotVersion = srv.UoTVersion ?? 2;
  } else if (proto === 'socks' || proto === 'http') {
    const srv = s.servers?.[0] || {};
    const u = srv.users?.[0] || {};
    base.address = srv.address || '';
    base.port = srv.port ?? (proto === 'socks' ? 1080 : 8080);
    base.username = u.user || '';
    base.password = u.pass || '';
  } else if (proto === 'wireguard') {
    const peer = s.peers?.[0] || {};
    base.wgSecretKey = s.secretKey || '';
    base.wgAddress = Array.isArray(s.address) ? s.address : [];
    base.wgMtu = s.mtu ?? 1420;
    base.wgReserved = Array.isArray(s.reserved) ? s.reserved.join(', ') : '';
    base.wgWorkers = s.workers;
    base.wgDomainStrategy = s.domainStrategy || 'ForceIP';
    base.wgPeerPublicKey = peer.publicKey || '';
    base.wgPeerPsk = peer.preSharedKey || '';
    base.wgPeerEndpoint = peer.endpoint || '';
    base.wgPeerAllowedIPs = Array.isArray(peer.allowedIPs) ? peer.allowedIPs : ['0.0.0.0/0', '::/0'];
    base.wgPeerKeepAlive = peer.keepAlive ?? 0;
  } else if (proto === 'dns') {
    base.dnsNetwork = s.network || '';
    base.dnsAddress = s.address || '';
    base.dnsPort = s.port;
    base.dnsNonIPQuery = s.nonIPQuery || 'drop';
  } else if (proto === 'loopback') {
    base.loopbackInboundTag = s.inboundTag || '';
  }

  return base;
}

export function buildOutboundFromForm(v: OutboundFormValues, existing?: XrayOutbound | null): XrayOutbound {
  const proto = (v.protocol || 'freedom').trim().toLowerCase();
  const out: XrayOutbound = {
    ...(existing && existing.protocol === proto ? existing : {}),
    tag: v.tag.trim(),
    protocol: proto,
  };

  if (v.sendThrough?.trim()) {
    out.sendThrough = v.sendThrough.trim();
  } else {
    delete out.sendThrough;
  }

  let settings: Record<string, any> = {};
  if (proto === 'freedom') {
    if (v.freedomDomainStrategy && v.freedomDomainStrategy !== 'AsIs') {
      settings.domainStrategy = v.freedomDomainStrategy;
    }
    if (v.freedomRedirect?.trim()) {
      settings.redirect = v.freedomRedirect.trim();
    }
    if (v.freedomFragmentEnabled) {
      settings.fragment = {
        packets: v.freedomFragmentPackets?.trim() || 'tlshello',
        length: v.freedomFragmentLength?.trim() || '100-200',
        interval: v.freedomFragmentInterval?.trim() || '10-20',
      };
    }
  } else if (proto === 'blackhole') {
    settings = v.blackholeResponseType === 'http' ? { response: { type: 'http' } } : {};
  } else if (proto === 'vless') {
    const user: Record<string, any> = {
      id: (v.uuid || '').trim(),
      encryption: (v.vlessEncryption || 'none').trim() || 'none',
      level: 0,
    };
    if (v.flow?.trim()) {
      user.flow = v.flow.trim();
    }
    settings = {
      vnext: [
        {
          address: (v.address || '').trim(),
          port: Number(v.port || 443),
          users: [user],
        },
      ],
    };
  } else if (proto === 'vmess') {
    settings = {
      vnext: [
        {
          address: (v.address || '').trim(),
          port: Number(v.port || 443),
          users: [
            {
              id: (v.uuid || '').trim(),
              security: v.vmessSecurity || 'auto',
              level: 0,
            },
          ],
        },
      ],
    };
  } else if (proto === 'trojan') {
    settings = {
      servers: [
        {
          address: (v.address || '').trim(),
          port: Number(v.port || 443),
          password: v.password || '',
          level: 0,
        },
      ],
    };
  } else if (proto === 'shadowsocks') {
    const srv: Record<string, any> = {
      address: (v.address || '').trim(),
      port: Number(v.port || 8388),
      method: v.ssMethod || '2022-blake3-aes-128-gcm',
      password: v.password || '',
      level: 0,
    };
    if (v.ssUot) {
      srv.uot = true;
      srv.UoTVersion = Number(v.ssUotVersion || 2);
    }
    settings = { servers: [srv] };
  } else if (proto === 'socks' || proto === 'http') {
    const srv: Record<string, any> = {
      address: (v.address || '').trim(),
      port: Number(v.port || (proto === 'socks' ? 1080 : 8080)),
    };
    if (v.username?.trim() || v.password) {
      srv.users = [{ user: (v.username || '').trim(), pass: v.password || '' }];
    }
    settings = { servers: [srv] };
  } else if (proto === 'wireguard') {
    const peer: Record<string, any> = {
      publicKey: (v.wgPeerPublicKey || '').trim(),
      endpoint: (v.wgPeerEndpoint || '').trim(),
    };
    if (v.wgPeerPsk?.trim()) peer.preSharedKey = v.wgPeerPsk.trim();
    if (v.wgPeerAllowedIPs?.length) peer.allowedIPs = v.wgPeerAllowedIPs;
    if (v.wgPeerKeepAlive && v.wgPeerKeepAlive > 0) peer.keepAlive = Number(v.wgPeerKeepAlive);

    settings = {
      secretKey: (v.wgSecretKey || '').trim(),
      address: v.wgAddress?.length ? v.wgAddress : ['172.16.0.2/32'],
      peers: [peer],
      mtu: Number(v.wgMtu || 1420),
    };
    if (v.wgDomainStrategy) settings.domainStrategy = v.wgDomainStrategy;
    if (v.wgWorkers && v.wgWorkers > 0) settings.workers = Number(v.wgWorkers);
    if (v.wgReserved?.trim()) {
      const nums = v.wgReserved
        .split(/[\s,]+/)
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 255);
      if (nums.length > 0) settings.reserved = nums;
    }
  } else if (proto === 'dns') {
    if (v.dnsNetwork) settings.network = v.dnsNetwork;
    if (v.dnsAddress?.trim()) settings.address = v.dnsAddress.trim();
    if (v.dnsPort && v.dnsPort > 0) settings.port = Number(v.dnsPort);
    if (v.dnsNonIPQuery) settings.nonIPQuery = v.dnsNonIPQuery;
  } else if (proto === 'loopback') {
    settings = { inboundTag: (v.loopbackInboundTag || '').trim() };
  }
  out.settings = settings;

  const supportsStream = ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http'].includes(proto);
  const supportsTransport = ['vless', 'vmess', 'trojan'].includes(proto);
  const streamSettings: Record<string, any> = {};

  if (supportsTransport) {
    const net = v.network || 'tcp';
    const sec = v.security || 'none';
    streamSettings.network = net;
    streamSettings.security = sec;

    if (net === 'ws') {
      streamSettings.wsSettings = {
        path: v.wsPath || '/',
        ...(v.wsHost?.trim() ? { headers: { Host: v.wsHost.trim() } } : {}),
      };
    } else if (net === 'grpc') {
      streamSettings.grpcSettings = {
        serviceName: v.grpcServiceName || 'grpc',
        ...(v.grpcAuthority?.trim() ? { authority: v.grpcAuthority.trim() } : {}),
      };
    } else if (net === 'xhttp') {
      streamSettings.xhttpSettings = {
        path: v.xhttpPath || '/',
        ...(v.xhttpHost?.trim() ? { host: v.xhttpHost.trim() } : {}),
        ...(v.xhttpMode ? { mode: v.xhttpMode } : {}),
      };
    } else if (net === 'httpupgrade') {
      streamSettings.httpupgradeSettings = {
        path: v.httpupgradePath || '/',
        ...(v.httpupgradeHost?.trim() ? { host: v.httpupgradeHost.trim() } : {}),
      };
    }

    if (sec === 'tls') {
      const tls: Record<string, any> = {};
      if (v.tlsServerName?.trim()) tls.serverName = v.tlsServerName.trim();
      if (v.tlsFingerprint) tls.fingerprint = v.tlsFingerprint;
      if (v.tlsAlpn?.length) tls.alpn = v.tlsAlpn;
      if (v.tlsAllowInsecure) tls.allowInsecure = true;
      streamSettings.tlsSettings = tls;
    } else if (sec === 'reality') {
      streamSettings.realitySettings = {
        serverName: (v.realityServerName || '').trim(),
        fingerprint: v.realityFingerprint || 'chrome',
        publicKey: (v.realityPublicKey || '').trim(),
        shortId: (v.realityShortId || '').trim(),
        spiderX: v.realitySpiderX || '/',
      };
    }
  }

  const sockopt: Record<string, any> = {};
  if (v.dialerProxy?.trim()) sockopt.dialerProxy = v.dialerProxy.trim();
  if (v.tcpFastOpen) sockopt.tcpFastOpen = true;
  if (Object.keys(sockopt).length > 0) {
    streamSettings.sockopt = sockopt;
  }

  if (supportsStream && Object.keys(streamSettings).length > 0) {
    out.streamSettings = streamSettings;
  } else if (Object.keys(sockopt).length > 0) {
    out.streamSettings = { sockopt };
  } else {
    delete out.streamSettings;
  }

  if (v.muxEnabled) {
    out.mux = {
      enabled: true,
      concurrency: Number(v.muxConcurrency ?? 8),
      xudpConcurrency: Number(v.muxXudpConcurrency ?? 16),
      xudpProxyUDP443: v.muxXudpProxyUDP443 || 'reject',
    };
  } else {
    delete out.mux;
  }

  return out;
}

function decodeBase64Flexible(input: string): string {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function sanitizeTag(raw: string, fallback: string): string {
  const cleaned = decodeURIComponentSafe(raw)
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w.-]/g, '-');
  if (!cleaned || cleaned === 'mcui-api') return fallback;
  return cleaned.slice(0, 48);
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function buildStreamFromQuery(q: URLSearchParams): Record<string, any> {
  const network = (q.get('type') || 'tcp').toLowerCase();
  const security = (q.get('security') || 'none').toLowerCase();
  const st: Record<string, any> = { network, security };

  if (network === 'ws') {
    st.wsSettings = {
      path: q.get('path') || '/',
      ...(q.get('host') ? { headers: { Host: q.get('host')! } } : {}),
    };
  } else if (network === 'grpc') {
    st.grpcSettings = {
      serviceName: q.get('serviceName') || 'grpc',
      ...(q.get('authority') ? { authority: q.get('authority')! } : {}),
    };
  } else if (network === 'xhttp') {
    st.xhttpSettings = {
      path: q.get('path') || '/',
      ...(q.get('host') ? { host: q.get('host')! } : {}),
      ...(q.get('mode') ? { mode: q.get('mode')! } : {}),
    };
  } else if (network === 'httpupgrade') {
    st.httpupgradeSettings = {
      path: q.get('path') || '/',
      ...(q.get('host') ? { host: q.get('host')! } : {}),
    };
  }

  if (security === 'tls') {
    const tls: Record<string, any> = {};
    if (q.get('sni')) tls.serverName = q.get('sni');
    if (q.get('fp')) tls.fingerprint = q.get('fp');
    if (q.get('alpn')) tls.alpn = q.get('alpn')!.split(',').map((s) => s.trim()).filter(Boolean);
    if (q.get('allowInsecure') === '1' || q.get('allowInsecure') === 'true') tls.allowInsecure = true;
    st.tlsSettings = tls;
  } else if (security === 'reality') {
    st.realitySettings = {
      serverName: q.get('sni') || '',
      fingerprint: q.get('fp') || 'chrome',
      publicKey: q.get('pbk') || '',
      shortId: q.get('sid') || '',
      spiderX: q.get('spx') || '/',
    };
  }
  return st;
}

export function parseShareLinkToOutbound(rawLink: string, preferredTag?: string): XrayOutbound {
  const link = rawLink.trim();
  if (!link) throw new Error('请输入分享链接');

  if (link.startsWith('vmess://')) {
    const jsonText = decodeBase64Flexible(link.slice('vmess://'.length));
    const v = JSON.parse(jsonText) as Record<string, any>;
    const host = String(v.add || '').trim();
    const port = Number(v.port || 443);
    const id = String(v.id || '').trim();
    if (!host || !port || !id) throw new Error('VMess 链接缺少主机、端口或 UUID');
    const net = String(v.net || 'tcp').toLowerCase();
    const sec = v.tls === 'tls' ? 'tls' : 'none';
    const st: Record<string, any> = { network: net, security: sec };
    if (net === 'ws') {
      st.wsSettings = { path: v.path || '/', ...(v.host ? { headers: { Host: v.host } } : {}) };
    } else if (net === 'grpc') {
      st.grpcSettings = { serviceName: v.path || 'grpc' };
    } else if (net === 'httpupgrade') {
      st.httpupgradeSettings = { path: v.path || '/', ...(v.host ? { host: v.host } : {}) };
    } else if (net === 'xhttp') {
      st.xhttpSettings = { path: v.path || '/', ...(v.host ? { host: v.host } : {}) };
    }
    if (sec === 'tls') {
      st.tlsSettings = {
        ...(v.sni || v.host ? { serverName: v.sni || v.host } : {}),
        ...(v.fp ? { fingerprint: v.fp } : {}),
        ...(v.alpn ? { alpn: String(v.alpn).split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      };
    }
    return {
      tag: sanitizeTag(preferredTag || String(v.ps || ''), `vmess-${port}`),
      protocol: 'vmess',
      settings: {
        vnext: [{ address: host, port, users: [{ id, security: v.scy || 'auto', level: 0 }] }],
      },
      streamSettings: st,
    };
  }

  if (link.startsWith('ss://')) {
    const hashIdx = link.indexOf('#');
    const remark = hashIdx >= 0 ? link.slice(hashIdx + 1) : '';
    const body = (hashIdx >= 0 ? link.slice(5, hashIdx) : link.slice(5)).split('?')[0];
    let method = '';
    let password = '';
    let host = '';
    let port = 8388;

    if (body.includes('@')) {
      const atIdx = body.lastIndexOf('@');
      const userPart = body.slice(0, atIdx);
      const addrPart = body.slice(atIdx + 1);
      const decodedUser = userPart.includes(':') ? decodeURIComponentSafe(userPart) : decodeBase64Flexible(userPart);
      const colonIdx = decodedUser.indexOf(':');
      if (colonIdx <= 0) throw new Error('Shadowsocks 链接缺少加密方式或密码');
      method = decodedUser.slice(0, colonIdx);
      password = decodedUser.slice(colonIdx + 1);
      const parsedAddr = new URL(`http://${addrPart}`);
      host = parsedAddr.hostname.replace(/^\[|\]$/g, '');
      port = Number(parsedAddr.port || 8388);
    } else {
      const decoded = decodeBase64Flexible(body);
      const atIdx = decoded.lastIndexOf('@');
      if (atIdx <= 0) throw new Error('Shadowsocks 链接格式无效');
      const userPart = decoded.slice(0, atIdx);
      const addrPart = decoded.slice(atIdx + 1);
      const colonIdx = userPart.indexOf(':');
      method = userPart.slice(0, colonIdx);
      password = userPart.slice(colonIdx + 1);
      const parsedAddr = new URL(`http://${addrPart}`);
      host = parsedAddr.hostname.replace(/^\[|\]$/g, '');
      port = Number(parsedAddr.port || 8388);
    }
    return {
      tag: sanitizeTag(preferredTag || remark, `ss-${port}`),
      protocol: 'shadowsocks',
      settings: {
        servers: [{ address: host, port, method, password, level: 0 }],
      },
    };
  }

  const url = new URL(link);
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || (scheme === 'socks' ? 1080 : scheme === 'http' ? 8080 : 443));
  const remark = url.hash.replace(/^#/, '');

  if (scheme === 'vless') {
    const id = decodeURIComponentSafe(url.username);
    if (!host || !id) throw new Error('VLESS 链接缺少服务器地址或 UUID');
    const q = url.searchParams;
    const user: Record<string, any> = {
      id,
      encryption: q.get('encryption') || 'none',
      level: 0,
    };
    if (q.get('flow')) user.flow = q.get('flow');
    return {
      tag: sanitizeTag(preferredTag || remark, `vless-${port}`),
      protocol: 'vless',
      settings: { vnext: [{ address: host, port, users: [user] }] },
      streamSettings: buildStreamFromQuery(q),
    };
  }

  if (scheme === 'trojan') {
    const password = decodeURIComponentSafe(url.username);
    if (!host || !password) throw new Error('Trojan 链接缺少服务器地址或密码');
    const q = url.searchParams;
    if (!q.has('security')) q.set('security', 'tls');
    return {
      tag: sanitizeTag(preferredTag || remark, `trojan-${port}`),
      protocol: 'trojan',
      settings: { servers: [{ address: host, port, password, level: 0 }] },
      streamSettings: buildStreamFromQuery(q),
    };
  }

  if (scheme === 'socks' || scheme === 'socks5' || scheme === 'http' || scheme === 'https') {
    const proto = scheme === 'socks5' ? 'socks' : scheme === 'https' ? 'http' : scheme;
    const srv: Record<string, any> = { address: host, port };
    if (url.username || url.password) {
      srv.users = [{ user: decodeURIComponentSafe(url.username), pass: decodeURIComponentSafe(url.password) }];
    }
    const out: XrayOutbound = {
      tag: sanitizeTag(preferredTag || remark, `${proto}-${port}`),
      protocol: proto,
      settings: { servers: [srv] },
    };
    if (scheme === 'https') {
      out.streamSettings = { network: 'tcp', security: 'tls' };
    }
    return out;
  }

  throw new Error(`暂不支持该链接协议 (${scheme}://)，请使用 VLESS / VMess / Trojan / SS / SOCKS / HTTP 链接`);
}

export function summarizeOutbound(ob: XrayOutbound): string {
  const proto = (ob.protocol || '').toLowerCase();
  const s = ob.settings || {};
  const st = ob.streamSettings || {};
  const dialer = st.sockopt?.dialerProxy ? ` · via ${st.sockopt.dialerProxy}` : '';

  if (proto === 'freedom') {
    const ds = s.domainStrategy || 'AsIs';
    const frag = s.fragment ? ' · fragment' : '';
    return `策略 ${ds}${s.redirect ? ` · 重定向 ${s.redirect}` : ''}${frag}`;
  }
  if (proto === 'blackhole') {
    return `响应 ${s.response?.type === 'http' ? 'HTTP 403' : '静默丢弃'}`;
  }
  if (proto === 'vless' || proto === 'vmess') {
    const v = s.vnext?.[0];
    if (!v) return '未配置目标服务器';
    const transport = [st.network || 'tcp', st.security && st.security !== 'none' ? st.security : '']
      .filter(Boolean)
      .join(' / ');
    return `${v.address}:${v.port} (${transport})${dialer}`;
  }
  if (proto === 'trojan' || proto === 'shadowsocks' || proto === 'socks' || proto === 'http') {
    const srv = s.servers?.[0];
    if (!srv) return '未配置目标服务器';
    const extra = proto === 'shadowsocks' && srv.method ? ` · ${srv.method}` : '';
    const sec = st.security && st.security !== 'none' ? ` · ${st.security}` : '';
    return `${srv.address}:${srv.port}${extra}${sec}${dialer}`;
  }
  if (proto === 'wireguard') {
    const peer = s.peers?.[0];
    return peer?.endpoint ? `Endpoint ${peer.endpoint}` : 'WireGuard 隧道';
  }
  if (proto === 'dns') {
    return s.address ? `DNS ${s.address}:${s.port || 53}` : '内置 DNS 出站';
  }
  if (proto === 'loopback') {
    return s.inboundTag ? `回环至 ${s.inboundTag}` : '回环出站';
  }
  return `${ob.protocol}${dialer}`;
}

export function summarizeRoutingRule(rule: XrayRoutingRule): string {
  const parts: string[] = [];
  if (rule.inboundTag?.length) parts.push(`入站: ${rule.inboundTag.join(', ')}`);
  if (rule.domain?.length) parts.push(`域名: ${rule.domain.slice(0, 3).join(', ')}${rule.domain.length > 3 ? ` (+${rule.domain.length - 3})` : ''}`);
  if (rule.ip?.length) parts.push(`IP: ${rule.ip.slice(0, 3).join(', ')}${rule.ip.length > 3 ? ` (+${rule.ip.length - 3})` : ''}`);
  if (rule.port) parts.push(`端口: ${rule.port}`);
  if (rule.sourcePort) parts.push(`源端口: ${rule.sourcePort}`);
  if (rule.network) parts.push(`网络: ${rule.network}`);
  if (rule.protocol?.length) parts.push(`协议: ${rule.protocol.join(', ')}`);
  if (rule.user?.length) parts.push(`用户: ${rule.user.join(', ')}`);
  if (rule.source?.length) parts.push(`源 IP: ${rule.source.join(', ')}`);
  if (rule.attrs && Object.keys(rule.attrs).length > 0) parts.push('attrs');
  return parts.join(' | ') || '未设置条件';
}

export interface RoutingRulePreset {
  key: string;
  label: string;
  preferredOutbound: string;
  rule: XrayRoutingRule;
}

export const ROUTING_RULE_PRESETS: RoutingRulePreset[] = [
  {
    key: 'block-private',
    label: '屏蔽私有 / 局域网 IP (geoip:private)',
    preferredOutbound: 'blocked',
    rule: { type: 'field', ip: ['geoip:private'], outboundTag: 'blocked' },
  },
  {
    key: 'block-ads',
    label: '屏蔽广告域名 (geosite:category-ads-all)',
    preferredOutbound: 'blocked',
    rule: { type: 'field', domain: ['geosite:category-ads-all'], outboundTag: 'blocked' },
  },
  {
    key: 'block-bt',
    label: '屏蔽 BT / PT 协议 (bittorrent)',
    preferredOutbound: 'blocked',
    rule: { type: 'field', protocol: ['bittorrent'], outboundTag: 'blocked' },
  },
  {
    key: 'block-smtp',
    label: '屏蔽邮件端口 (25,465,587)',
    preferredOutbound: 'blocked',
    rule: { type: 'field', port: '25,465,587', outboundTag: 'blocked' },
  },
  {
    key: 'block-quic',
    label: '屏蔽 QUIC (UDP 443)',
    preferredOutbound: 'blocked',
    rule: { type: 'field', network: 'udp', port: '443', outboundTag: 'blocked' },
  },
  {
    key: 'route-openai',
    label: 'OpenAI / ChatGPT 分流模板',
    preferredOutbound: 'direct',
    rule: { type: 'field', domain: ['geosite:openai'], outboundTag: 'direct' },
  },
  {
    key: 'route-cn',
    label: '国内域名与 IP 直连模板',
    preferredOutbound: 'direct',
    rule: { type: 'field', domain: ['geosite:cn'], ip: ['geoip:cn'], outboundTag: 'direct' },
  },
];
