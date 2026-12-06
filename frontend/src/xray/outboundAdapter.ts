import type { XrayOutbound, XrayRoutingRule } from '../api';
import { tr, type TxFn } from '../i18n';
import { OUTBOUND_DOMAIN_STRATEGIES, STRUCTURED_OUTBOUND_PROTOCOLS } from './constants';
import type { FreedomNoiseItem, OutboundFormValues, WireguardPeerItem } from './types';

type Raw = Record<string, any>;

function asObj(v: unknown): Raw {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {};
}

function asArr(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function canonicalDomainStrategy(v: unknown): string {
  const s = asStr(v);
  if (!s) return '';
  return OUTBOUND_DOMAIN_STRATEGIES.find((item) => item.toLowerCase() === s.toLowerCase()) ?? '';
}

export function freedomDomainStrategyFromWire(ob: XrayOutbound): string {
  const settings = asObj(ob.settings);
  const sockopt = asObj(asObj(ob.streamSettings).sockopt);
  const root = canonicalDomainStrategy((ob as Raw).targetStrategy);
  const settingsStrategy = canonicalDomainStrategy(settings.targetStrategy || settings.domainStrategy);
  const legacy = root && root !== 'AsIs' ? root : settingsStrategy;
  if (legacy && legacy !== 'AsIs') return legacy;
  return canonicalDomainStrategy(sockopt.domainStrategy);
}

export function parseCommaList(raw?: string | string[]): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (!raw) return [];
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function joinCommaList(list?: string[]): string {
  return Array.isArray(list) ? list.join(', ') : '';
}

export function makeUniqueTag(base: string, existingTags: Iterable<string>): string {
  const used = new Set(existingTags);
  const clean = base.trim() || 'outbound';
  if (!used.has(clean)) return clean;
  let i = 2;
  while (used.has(`${clean}-${i}`)) i += 1;
  return `${clean}-${i}`;
}

export function extractOutboundFormValues(ob: XrayOutbound): OutboundFormValues {
  const protocol = asStr(ob.protocol, 'vless').toLowerCase();
  const settings = asObj(ob.settings);
  const stream = asObj(ob.streamSettings);
  const sockopt = asObj(stream.sockopt);
  const mux = asObj(ob.mux);

  const values: OutboundFormValues = {
    tag: asStr(ob.tag),
    protocol,
    sendThrough: asStr(ob.sendThrough) || undefined,
    targetStrategy: canonicalDomainStrategy((ob as Raw).targetStrategy) || undefined,
    network: asStr(stream.network, protocol === 'hysteria' ? 'hysteria' : 'tcp'),
    security: asStr(stream.security, protocol === 'hysteria' ? 'tls' : 'none'),
  };

  if (protocol === 'freedom') {
    const frag = asObj(settings.fragment);
    const noises = asArr(settings.noises);
    values.freedomDomainStrategy = freedomDomainStrategyFromWire(ob) || 'AsIs';
    values.freedomRedirect = asStr(settings.redirect) || undefined;
    values.freedomUserLevel = asNum(settings.userLevel);
    values.freedomProxyProtocol = asNum(settings.proxyProtocol);
    if (Object.keys(frag).length > 0) {
      values.freedomFragmentEnabled = true;
      values.freedomFragmentPackets = asStr(frag.packets, 'tlshello');
      values.freedomFragmentLength = asStr(frag.length, '10-20');
      values.freedomFragmentInterval = asStr(frag.interval, '10-20');
      values.freedomFragmentMaxSplit = asStr(frag.maxSplit) || undefined;
    }
    if (noises.length > 0) {
      values.freedomNoises = noises.map((n): FreedomNoiseItem => {
        const obj = asObj(n);
        return {
          type: (asStr(obj.type, 'rand') as FreedomNoiseItem['type']) || 'rand',
          packet: asStr(obj.packet, '10-20'),
          delay: asStr(obj.delay, '10-20'),
          applyTo: (asStr(obj.applyTo, 'ip') as FreedomNoiseItem['applyTo']) || 'ip',
        };
      });
    }
  } else if (protocol === 'blackhole') {
    values.blackholeResponseType = (asObj(settings.response).type === 'http' ? 'http' : 'none');
  } else if (protocol === 'vless') {
    const vnext0 = asObj(asArr(settings.vnext)[0]);
    const user0 = asObj(asArr(vnext0.users)[0]);
    values.address = asStr(vnext0.address || settings.address);
    values.port = asNum(vnext0.port ?? settings.port) ?? 443;
    values.uuid = asStr(user0.id || settings.id);
    values.flow = asStr(user0.flow || settings.flow) || undefined;
    values.vlessEncryption = asStr(user0.encryption || settings.encryption, 'none');
    const rev = asObj(user0.reverse ?? settings.reverse);
    values.vlessReverseTag = asStr(rev.tag) || undefined;
    values.vlessTestpre = asNum(user0.testpre ?? settings.testpre);
  } else if (protocol === 'vmess') {
    const vnext0 = asObj(asArr(settings.vnext)[0]);
    const user0 = asObj(asArr(vnext0.users)[0]);
    values.address = asStr(vnext0.address);
    values.port = asNum(vnext0.port) ?? 443;
    values.uuid = asStr(user0.id);
    values.vmessSecurity = asStr(user0.security, 'auto');
  } else if (protocol === 'trojan') {
    const srv0 = asObj(asArr(settings.servers)[0]);
    values.address = asStr(srv0.address);
    values.port = asNum(srv0.port) ?? 443;
    values.password = asStr(srv0.password);
  } else if (protocol === 'shadowsocks') {
    const srv0 = asObj(asArr(settings.servers)[0]);
    values.address = asStr(srv0.address || settings.address);
    values.port = asNum(srv0.port ?? settings.port) ?? 8388;
    values.ssMethod = asStr(srv0.method || settings.method, 'aes-256-gcm');
    values.password = asStr(srv0.password || settings.password);
    values.ssUot = Boolean(srv0.uot ?? settings.uot);
    values.ssUotVersion = asNum(srv0.uotVersion ?? settings.uotVersion);
  } else if (protocol === 'hysteria') {
    const hy = asObj(stream.hysteriaSettings);
    values.address = asStr(settings.address);
    values.port = asNum(settings.port) ?? 443;
    values.network = 'hysteria';
    values.security = asStr(stream.security, 'tls');
    values.hysteriaAuth = asStr(hy.auth);
    values.hysteriaUdpIdleTimeout = asNum(hy.udpIdleTimeout) ?? 60;
  } else if (protocol === 'socks' || protocol === 'http') {
    const srv0 = asObj(asArr(settings.servers)[0]);
    const user0 = asObj(asArr(srv0.users)[0]);
    values.address = asStr(srv0.address);
    values.port = asNum(srv0.port) ?? (protocol === 'socks' ? 1080 : 8080);
    values.username = asStr(user0.user) || undefined;
    values.password = asStr(user0.pass) || undefined;
    if (protocol === 'http' && settings.headers && typeof settings.headers === 'object') {
      values.httpHeadersJson = JSON.stringify(settings.headers, null, 2);
    }
  } else if (protocol === 'wireguard') {
    values.wgSecretKey = asStr(settings.secretKey);
    values.wgAddress = asArr(settings.address).map(String).join(', ');
    values.wgMtu = asNum(settings.mtu) ?? 1420;
    values.wgReserved = asArr(settings.reserved).map(String).join(', ');
    values.wgRemoteDNS = asStr(settings.domainStrategy) || undefined;
    values.wgNoKernelTun = Boolean(settings.noKernelTun);
    values.wgPeers = asArr(settings.peers).map((p): WireguardPeerItem => {
      const peer = asObj(p);
      return {
        publicKey: asStr(peer.publicKey),
        preSharedKey: asStr(peer.preSharedKey) || undefined,
        endpoint: asStr(peer.endpoint),
        allowedIPs: asArr(peer.allowedIPs).length > 0 ? asArr(peer.allowedIPs).map(String) : ['0.0.0.0/0', '::/0'],
        keepAlive: asNum(peer.keepAlive),
      };
    });
  } else if (protocol === 'dns') {
    values.dnsNetwork = asStr(settings.network) || undefined;
    values.dnsAddress = asStr(settings.address) || undefined;
    values.dnsPort = asNum(settings.port);
    values.dnsUserLevel = asNum(settings.userLevel);
    values.dnsNonIPQuery = asStr(settings.nonIPQuery, 'drop');
  } else if (protocol === 'loopback') {
    values.loopbackInboundTag = asStr(settings.inboundTag);
  }

  // Transport fields
  const tcpHeader = asObj(asObj(stream.tcpSettings).header);
  values.tcpHeaderType = tcpHeader.type === 'http' ? 'http' : 'none';
  if (values.tcpHeaderType === 'http') {
    const req = asObj(tcpHeader.request);
    values.tcpHttpPath = asArr(req.path).map(String).join(', ');
    const hostHdr = asArr(asObj(req.headers).Host).map(String);
    values.tcpHttpHost = hostHdr.join(', ');
  }

  const kcp = asObj(stream.kcpSettings);
  values.kcpMtu = asNum(kcp.mtu);
  values.kcpTti = asNum(kcp.tti);
  values.kcpUplinkCapacity = asNum(kcp.uplinkCapacity);
  values.kcpDownlinkCapacity = asNum(kcp.downlinkCapacity);
  values.kcpCongestion = Boolean(kcp.congestion);

  const ws = asObj(stream.wsSettings);
  values.wsPath = asStr(ws.path) || '/';
  values.wsHost = asStr(ws.host || asObj(ws.headers).Host) || undefined;

  const grpc = asObj(stream.grpcSettings);
  values.grpcServiceName = asStr(grpc.serviceName) || undefined;
  values.grpcAuthority = asStr(grpc.authority) || undefined;
  values.grpcMultiMode = Boolean(grpc.multiMode);

  const hu = asObj(stream.httpupgradeSettings);
  values.httpupgradePath = asStr(hu.path) || '/';
  values.httpupgradeHost = asStr(hu.host) || undefined;

  const xhttp = asObj(stream.xhttpSettings);
  values.xhttpPath = asStr(xhttp.path) || '/';
  values.xhttpHost = asStr(xhttp.host) || undefined;
  values.xhttpMode = asStr(xhttp.mode, 'auto');
  const { path: _xp, host: _xh, mode: _xm, ...xhttpRest } = xhttp;
  if (Object.keys(xhttpRest).length > 0) {
    values.xhttpExtraJson = JSON.stringify(xhttpRest, null, 2);
  }

  // TLS
  const tls = asObj(stream.tlsSettings);
  values.tlsServerName = asStr(tls.serverName) || undefined;
  values.tlsFingerprint = asStr(tls.fingerprint) || undefined;
  values.tlsAlpn = asArr(tls.alpn).map(String);
  values.tlsEchConfigList = asStr(tls.echConfigList) || undefined;
  values.tlsVerifyPeerCertByName = asStr(tls.verifyPeerCertByName) || undefined;
  values.tlsPinnedPeerCertSha256 = asStr(tls.pinnedPeerCertSha256) || undefined;
  values.tlsAllowInsecure = Boolean(tls.allowInsecure);

  // REALITY
  const reality = asObj(stream.realitySettings);
  values.realityServerName = asStr(reality.serverName) || undefined;
  values.realityFingerprint = asStr(reality.fingerprint, 'chrome');
  values.realityPublicKey = asStr(reality.publicKey) || undefined;
  values.realityShortId = asStr(reality.shortId) || undefined;
  values.realitySpiderX = asStr(reality.spiderX, '/');
  values.realityMldsa65Verify = asStr(reality.mldsa65Verify) || undefined;

  // Sockopt
  const he = asObj(sockopt.happyEyeballs);
  const hasSockopt = Object.keys(sockopt).length > 0;
  values.sockoptEnabled = hasSockopt;
  values.dialerProxy = asStr(sockopt.dialerProxy) || undefined;
  values.sockoptDomainStrategy = canonicalDomainStrategy(sockopt.domainStrategy) || undefined;
  values.sockoptAddressPortStrategy = asStr(sockopt.addressPortStrategy) || undefined;
  values.sockoptTcpFastOpen = Boolean(sockopt.tcpFastOpen);
  values.sockoptTcpMptcp = Boolean(sockopt.tcpMptcp);
  values.sockoptPenetrate = Boolean(sockopt.penetrate);
  values.sockoptTcpKeepAliveInterval = asNum(sockopt.tcpKeepAliveInterval);
  values.sockoptTcpKeepAliveIdle = asNum(sockopt.tcpKeepAliveIdle);
  values.sockoptTcpUserTimeout = asNum(sockopt.tcpUserTimeout);
  values.sockoptTcpCongestion = asStr(sockopt.tcpcongestion) || undefined;
  values.sockoptMark = asNum(sockopt.mark);
  values.sockoptInterface = asStr(sockopt.interface) || undefined;
  values.sockoptTproxy = asStr(sockopt.tproxy) || undefined;
  values.sockoptHappyEyeballsEnabled = Object.keys(he).length > 0;
  values.sockoptHeTryDelayMs = asNum(he.tryDelayMs);
  values.sockoptHePrioritizeIPv6 = Boolean(he.prioritizeIPv6);
  values.sockoptHeInterleave = asNum(he.interleave);
  values.sockoptHeMaxConcurrentTry = asNum(he.maxConcurrentTry);

  // Mux
  values.muxEnabled = Boolean(mux.enabled);
  values.muxConcurrency = asNum(mux.concurrency) ?? 8;
  values.muxXudpConcurrency = asNum(mux.xudpConcurrency) ?? 16;
  values.muxXudpProxyUDP443 = asStr(mux.xudpProxyUDP443, 'reject');

  if (!STRUCTURED_OUTBOUND_PROTOCOLS.has(protocol)) {
    values.rawOutboundJson = JSON.stringify(ob, null, 2);
  }
  return values;
}

function buildStreamSettings(vals: OutboundFormValues, existingStream?: Raw): Raw | undefined {
  const proto = (vals.protocol || '').toLowerCase();
  const supportsStream = ['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria', 'socks', 'http'].includes(proto);
  const existing = existingStream ? { ...existingStream } : {};

  let sockopt: Raw | undefined;
  if (vals.sockoptEnabled || vals.dialerProxy) {
    sockopt = {};
    if (vals.dialerProxy?.trim()) sockopt.dialerProxy = vals.dialerProxy.trim();
    if (vals.sockoptDomainStrategy) sockopt.domainStrategy = vals.sockoptDomainStrategy;
    if (vals.sockoptAddressPortStrategy && vals.sockoptAddressPortStrategy !== 'none') {
      sockopt.addressPortStrategy = vals.sockoptAddressPortStrategy;
    }
    if (vals.sockoptTcpFastOpen) sockopt.tcpFastOpen = true;
    if (vals.sockoptTcpMptcp) sockopt.tcpMptcp = true;
    if (vals.sockoptPenetrate) sockopt.penetrate = true;
    if (vals.sockoptTcpKeepAliveInterval && vals.sockoptTcpKeepAliveInterval > 0) {
      sockopt.tcpKeepAliveInterval = vals.sockoptTcpKeepAliveInterval;
    }
    if (vals.sockoptTcpKeepAliveIdle && vals.sockoptTcpKeepAliveIdle > 0) {
      sockopt.tcpKeepAliveIdle = vals.sockoptTcpKeepAliveIdle;
    }
    if (vals.sockoptTcpUserTimeout && vals.sockoptTcpUserTimeout > 0) {
      sockopt.tcpUserTimeout = vals.sockoptTcpUserTimeout;
    }
    if (vals.sockoptTcpCongestion) sockopt.tcpcongestion = vals.sockoptTcpCongestion;
    if (vals.sockoptMark && vals.sockoptMark > 0) sockopt.mark = vals.sockoptMark;
    if (vals.sockoptInterface?.trim()) sockopt.interface = vals.sockoptInterface.trim();
    if (vals.sockoptTproxy && vals.sockoptTproxy !== 'off') sockopt.tproxy = vals.sockoptTproxy;
    if (vals.sockoptHappyEyeballsEnabled) {
      const he: Raw = {};
      if (vals.sockoptHeTryDelayMs !== undefined) he.tryDelayMs = vals.sockoptHeTryDelayMs;
      if (vals.sockoptHePrioritizeIPv6) he.prioritizeIPv6 = true;
      if (vals.sockoptHeInterleave !== undefined) he.interleave = vals.sockoptHeInterleave;
      if (vals.sockoptHeMaxConcurrentTry !== undefined) he.maxConcurrentTry = vals.sockoptHeMaxConcurrentTry;
      if (Object.keys(he).length > 0) sockopt.happyEyeballs = he;
    }
    if (Object.keys(sockopt).length === 0) sockopt = undefined;
  }

  if (!supportsStream) {
    // Freedom etc. still support streamSettings.sockopt (and freedomDomainStrategy migration)
    const freedomSockopt: Raw = sockopt ? { ...sockopt } : {};
    if (proto === 'freedom' && vals.freedomDomainStrategy && vals.freedomDomainStrategy !== 'AsIs') {
      freedomSockopt.domainStrategy = vals.freedomDomainStrategy;
    }
    if (Object.keys(freedomSockopt).length === 0 && !existing.finalmask) return undefined;
    return {
      ...(existing.finalmask ? { finalmask: existing.finalmask } : {}),
      ...(Object.keys(freedomSockopt).length > 0 ? { sockopt: freedomSockopt } : {}),
    };
  }

  const network = proto === 'hysteria' ? 'hysteria' : (vals.network || 'tcp');
  const security = proto === 'hysteria' ? (vals.security === 'none' ? 'none' : 'tls') : (vals.security || 'none');
  const out: Raw = { network, security };

  if (existing.finalmask && typeof existing.finalmask === 'object') {
    out.finalmask = existing.finalmask;
  }
  if (sockopt) out.sockopt = sockopt;

  if (network === 'tcp') {
    if (vals.tcpHeaderType === 'http') {
      const paths = parseCommaList(vals.tcpHttpPath);
      const hosts = parseCommaList(vals.tcpHttpHost);
      out.tcpSettings = {
        header: {
          type: 'http',
          request: {
            version: '1.1',
            method: 'GET',
            path: paths.length > 0 ? paths : ['/'],
            headers: hosts.length > 0 ? { Host: hosts } : {},
          },
        },
      };
    } else {
      out.tcpSettings = { header: { type: 'none' } };
    }
  } else if (network === 'kcp') {
    out.kcpSettings = {
      mtu: vals.kcpMtu ?? 1350,
      tti: vals.kcpTti ?? 20,
      uplinkCapacity: vals.kcpUplinkCapacity ?? 5,
      downlinkCapacity: vals.kcpDownlinkCapacity ?? 20,
      congestion: Boolean(vals.kcpCongestion),
    };
  } else if (network === 'ws') {
    const host = vals.wsHost?.trim() || '';
    out.wsSettings = {
      path: vals.wsPath?.trim() || '/',
      ...(host ? { host, headers: { Host: host } } : {}),
    };
  } else if (network === 'grpc') {
    out.grpcSettings = {
      serviceName: vals.grpcServiceName?.trim() || 'grpc',
      ...(vals.grpcAuthority?.trim() ? { authority: vals.grpcAuthority.trim() } : {}),
      multiMode: Boolean(vals.grpcMultiMode),
    };
  } else if (network === 'httpupgrade') {
    out.httpupgradeSettings = {
      path: vals.httpupgradePath?.trim() || '/',
      ...(vals.httpupgradeHost?.trim() ? { host: vals.httpupgradeHost.trim() } : {}),
    };
  } else if (network === 'xhttp') {
    let extra: Raw = {};
    if (vals.xhttpExtraJson?.trim()) {
      extra = JSON.parse(vals.xhttpExtraJson) as Raw;
    }
    out.xhttpSettings = {
      ...extra,
      path: vals.xhttpPath?.trim() || '/',
      host: vals.xhttpHost?.trim() || '',
      mode: vals.xhttpMode || 'auto',
    };
  } else if (network === 'hysteria') {
    out.hysteriaSettings = {
      version: 2,
      auth: vals.hysteriaAuth ?? '',
      udpIdleTimeout: vals.hysteriaUdpIdleTimeout ?? 60,
    };
  }

  if (security === 'tls') {
    const tls: Raw = {
      serverName: vals.tlsServerName?.trim() || '',
    };
    if (vals.tlsFingerprint) tls.fingerprint = vals.tlsFingerprint;
    if (vals.tlsAlpn && vals.tlsAlpn.length > 0) tls.alpn = vals.tlsAlpn;
    if (vals.tlsEchConfigList?.trim()) tls.echConfigList = vals.tlsEchConfigList.trim();
    if (vals.tlsVerifyPeerCertByName?.trim()) tls.verifyPeerCertByName = vals.tlsVerifyPeerCertByName.trim();
    if (vals.tlsPinnedPeerCertSha256?.trim()) tls.pinnedPeerCertSha256 = vals.tlsPinnedPeerCertSha256.trim();
    if (vals.tlsAllowInsecure) tls.allowInsecure = true;
    out.tlsSettings = tls;
  } else if (security === 'reality') {
    const reality: Raw = {
      serverName: vals.realityServerName?.trim() || '',
      fingerprint: vals.realityFingerprint || 'chrome',
      publicKey: vals.realityPublicKey?.trim() || '',
      shortId: vals.realityShortId?.trim() || '',
      spiderX: vals.realitySpiderX?.trim() || '/',
    };
    if (vals.realityMldsa65Verify?.trim()) {
      reality.mldsa65Verify = vals.realityMldsa65Verify.trim();
    }
    out.realitySettings = reality;
  }

  return out;
}

export function buildOutboundFromForm(vals: OutboundFormValues, existing?: XrayOutbound): XrayOutbound {
  const tag = (vals.tag || '').trim();
  const proto = (vals.protocol || 'vless').toLowerCase();

  if (!STRUCTURED_OUTBOUND_PROTOCOLS.has(proto) && vals.rawOutboundJson?.trim()) {
    const parsed = JSON.parse(vals.rawOutboundJson) as XrayOutbound;
    return { ...parsed, tag: tag || parsed.tag };
  }

  const out: XrayOutbound = {
    tag,
    protocol: proto,
  };
  if (vals.sendThrough?.trim()) out.sendThrough = vals.sendThrough.trim();
  if (vals.targetStrategy && vals.targetStrategy !== 'AsIs') {
    (out as Raw).targetStrategy = vals.targetStrategy;
  }

  if (proto === 'freedom') {
    const s: Raw = {};
    const ds = vals.freedomDomainStrategy || 'AsIs';
    if (ds !== 'AsIs') s.domainStrategy = ds;
    if (vals.freedomRedirect?.trim()) s.redirect = vals.freedomRedirect.trim();
    if (vals.freedomUserLevel !== undefined && vals.freedomUserLevel > 0) {
      s.userLevel = vals.freedomUserLevel;
    }
    if (vals.freedomProxyProtocol !== undefined && vals.freedomProxyProtocol > 0) {
      s.proxyProtocol = vals.freedomProxyProtocol;
    }
    if (vals.freedomFragmentEnabled) {
      s.fragment = {
        packets: vals.freedomFragmentPackets?.trim() || 'tlshello',
        length: vals.freedomFragmentLength?.trim() || '10-20',
        interval: vals.freedomFragmentInterval?.trim() || '10-20',
        ...(vals.freedomFragmentMaxSplit?.trim() ? { maxSplit: vals.freedomFragmentMaxSplit.trim() } : {}),
      };
    }
    if (vals.freedomNoises && vals.freedomNoises.length > 0) {
      s.noises = vals.freedomNoises.map((n) => ({
        type: n.type || 'rand',
        packet: n.packet || '10-20',
        delay: n.delay || '10-20',
        applyTo: n.applyTo || 'ip',
      }));
    }
    if (Object.keys(s).length > 0) out.settings = s;
  } else if (proto === 'blackhole') {
    out.settings = {
      response: { type: vals.blackholeResponseType === 'http' ? 'http' : 'none' },
    };
  } else if (proto === 'vless') {
    const user: Raw = {
      id: (vals.uuid || '').trim(),
      encryption: vals.vlessEncryption?.trim() || 'none',
      level: 0,
    };
    if (vals.flow) user.flow = vals.flow;
    if (vals.vlessReverseTag?.trim()) user.reverse = { tag: vals.vlessReverseTag.trim() };
    if (vals.vlessTestpre !== undefined && vals.vlessTestpre > 0) user.testpre = vals.vlessTestpre;
    out.settings = {
      vnext: [
        {
          address: (vals.address || '').trim(),
          port: Number(vals.port || 443),
          users: [user],
        },
      ],
    };
  } else if (proto === 'vmess') {
    out.settings = {
      vnext: [
        {
          address: (vals.address || '').trim(),
          port: Number(vals.port || 443),
          users: [
            {
              id: (vals.uuid || '').trim(),
              security: vals.vmessSecurity || 'auto',
              level: 0,
            },
          ],
        },
      ],
    };
  } else if (proto === 'trojan') {
    out.settings = {
      servers: [
        {
          address: (vals.address || '').trim(),
          port: Number(vals.port || 443),
          password: vals.password || '',
          level: 0,
        },
      ],
    };
  } else if (proto === 'shadowsocks') {
    const srv: Raw = {
      address: (vals.address || '').trim(),
      port: Number(vals.port || 8388),
      method: vals.ssMethod || 'aes-256-gcm',
      password: vals.password || '',
      level: 0,
    };
    if (vals.ssUot) {
      srv.uot = true;
      if (vals.ssUotVersion) srv.uotVersion = vals.ssUotVersion;
    }
    out.settings = { servers: [srv] };
  } else if (proto === 'hysteria') {
    out.settings = {
      address: (vals.address || '').trim(),
      port: Number(vals.port || 443),
      version: 2,
    };
  } else if (proto === 'socks' || proto === 'http') {
    const srv: Raw = {
      address: (vals.address || '').trim(),
      port: Number(vals.port || (proto === 'socks' ? 1080 : 8080)),
    };
    if (vals.username?.trim() || vals.password) {
      srv.users = [{ user: vals.username?.trim() || '', pass: vals.password || '' }];
    }
    const settings: Raw = { servers: [srv] };
    if (proto === 'http' && vals.httpHeadersJson?.trim()) {
      settings.headers = JSON.parse(vals.httpHeadersJson) as Raw;
    }
    out.settings = settings;
  } else if (proto === 'wireguard') {
    const reserved = parseCommaList(vals.wgReserved)
      .map((item) => Number(item))
      .filter((n) => Number.isFinite(n));
    const peers = (vals.wgPeers || []).map((peer) => ({
      publicKey: (peer.publicKey || '').trim(),
      ...(peer.preSharedKey?.trim() ? { preSharedKey: peer.preSharedKey.trim() } : {}),
      endpoint: (peer.endpoint || '').trim(),
      allowedIPs: peer.allowedIPs && peer.allowedIPs.length > 0 ? peer.allowedIPs : ['0.0.0.0/0', '::/0'],
      ...(peer.keepAlive && peer.keepAlive > 0 ? { keepAlive: peer.keepAlive } : {}),
    }));
    const settings: Raw = {
      secretKey: (vals.wgSecretKey || '').trim(),
      address: parseCommaList(vals.wgAddress),
      mtu: vals.wgMtu ?? 1420,
      peers,
    };
    if (reserved.length > 0) settings.reserved = reserved;
    if (vals.wgRemoteDNS && vals.wgRemoteDNS !== 'AsIs') settings.domainStrategy = vals.wgRemoteDNS;
    if (vals.wgNoKernelTun) settings.noKernelTun = true;
    out.settings = settings;
  } else if (proto === 'dns') {
    const settings: Raw = {};
    if (vals.dnsNetwork) settings.network = vals.dnsNetwork;
    if (vals.dnsAddress?.trim()) settings.address = vals.dnsAddress.trim();
    if (vals.dnsPort && vals.dnsPort > 0) settings.port = vals.dnsPort;
    if (vals.dnsUserLevel !== undefined && vals.dnsUserLevel > 0) settings.userLevel = vals.dnsUserLevel;
    if (vals.dnsNonIPQuery && vals.dnsNonIPQuery !== 'drop') settings.nonIPQuery = vals.dnsNonIPQuery;
    if (Object.keys(settings).length > 0) out.settings = settings;
  } else if (proto === 'loopback') {
    out.settings = { inboundTag: (vals.loopbackInboundTag || '').trim() };
  }

  const streamSettings = buildStreamSettings(vals, asObj(existing?.streamSettings));
  if (streamSettings) {
    out.streamSettings = streamSettings;
  }

  if (vals.muxEnabled) {
    out.mux = {
      enabled: true,
      concurrency: vals.muxConcurrency ?? 8,
      xudpConcurrency: vals.muxXudpConcurrency ?? 16,
      xudpProxyUDP443: vals.muxXudpProxyUDP443 || 'reject',
    };
  }

  return out;
}

export function summarizeOutbound(ob: XrayOutbound, tx: TxFn = tr): string {
  const proto = (ob.protocol || '').toLowerCase();
  const s = asObj(ob.settings);
  const stream = asObj(ob.streamSettings);
  const sockopt = asObj(stream.sockopt);
  const dialer = asStr(sockopt.dialerProxy);
  const via = dialer ? ` → via ${dialer}` : '';

  if (proto === 'freedom') {
    const parts = [freedomDomainStrategyFromWire(ob) || 'AsIs'];
    if (s.redirect) parts.push(`redirect=${s.redirect}`);
    if (s.fragment) parts.push('fragment');
    if (asArr(s.noises).length > 0) parts.push(`noises(${asArr(s.noises).length})`);
    return parts.join(' / ') + via;
  }
  if (proto === 'blackhole') {
    return (
      (asObj(s.response).type === 'http'
        ? tx('HTTP 403 拦截', 'HTTP 403 Block')
        : tx('静默丢弃', 'Silent Drop')) + via
    );
  }
  if (proto === 'loopback') {
    return `${tx('回环', 'Loopback')} -> inbound:${asStr(s.inboundTag) || '-'}`;
  }
  if (proto === 'dns') {
    return `${asStr(s.network, tx('原始', 'original'))} ${asStr(s.address, tx('使用DNS配置', 'use DNS config'))}${s.port ? ':' + s.port : ''}`;
  }
  if (proto === 'wireguard') {
    const peers = asArr(s.peers);
    const ep = asStr(asObj(peers[0]).endpoint);
    return `${ep || 'WireGuard'} (peers: ${peers.length})${via}`;
  }
  if (proto === 'hysteria') {
    const addr = asStr(s.address);
    const port = asNum(s.port);
    return `${addr || '-'}:${port || 443} (hy2/${asStr(stream.security, 'tls')})${via}`;
  }

  const vnext0 = asObj(asArr(s.vnext)[0]);
  const srv0 = asObj(asArr(s.servers)[0]);
  const addr = asStr(vnext0.address || srv0.address || s.address);
  const port = asNum(vnext0.port ?? srv0.port ?? s.port);
  if (addr) {
    const net = asStr(stream.network, 'tcp');
    const sec = asStr(stream.security, 'none');
    return `${addr}:${port ?? '-'} (${net}/${sec})${via}`;
  }
  return proto || 'custom';
}

export function summarizeRoutingRule(rule: XrayRoutingRule, tx: TxFn = tr): string {
  const parts: string[] = [];
  if (rule.inboundTag?.length) parts.push(`${tx('入站', 'Inbound')}:[${rule.inboundTag.join(',')}]`);
  if (rule.domain?.length) parts.push(`${tx('域名', 'Domain')}(${rule.domain.length}): ${rule.domain.slice(0, 2).join(', ')}`);
  if (rule.ip?.length) parts.push(`IP(${rule.ip.length}): ${rule.ip.slice(0, 2).join(', ')}`);
  if (rule.port) parts.push(`${tx('端口', 'Port')}:${rule.port}`);
  if (rule.source?.length) parts.push(`${tx('源IP', 'SrcIP')}:${rule.source.join(',')}`);
  if (rule.sourceIP?.length) parts.push(`${tx('源IP', 'SrcIP')}:${rule.sourceIP.join(',')}`);
  if (rule.sourcePort) parts.push(`${tx('源端口', 'SrcPort')}:${rule.sourcePort}`);
  if (rule.network) parts.push(`${tx('网络', 'Net')}:${rule.network}`);
  if (rule.protocol?.length) parts.push(`${tx('协议', 'Proto')}:${rule.protocol.join(',')}`);
  if (rule.user?.length) parts.push(`${tx('用户', 'User')}(${rule.user.length})`);
  if (rule.vlessRoute) parts.push(`vlessRoute:${rule.vlessRoute}`);
  if (rule.attrs && Object.keys(rule.attrs).length > 0) {
    parts.push(`${tx('属性', 'Attrs')}(${Object.keys(rule.attrs).length})`);
  }
  return parts.join(' | ') || tx('通用匹配规则', 'General matching rule');
}

export function validateRoutingRule(rule: XrayRoutingRule, tx: TxFn = tr): string | null {
  if (!rule.outboundTag?.trim() && !rule.balancerTag?.trim()) {
    return tx(
      '路由规则必须指定目标 outboundTag 或 balancerTag',
      'Routing rule must specify outboundTag or balancerTag',
    );
  }
  if (rule.outboundTag?.trim() && rule.balancerTag?.trim()) {
    return tx(
      'outboundTag 与 balancerTag 不能同时设置',
      'outboundTag and balancerTag cannot both be set',
    );
  }
  const hasMatcher = Boolean(
    rule.domain?.length ||
      rule.ip?.length ||
      rule.port?.trim() ||
      rule.source?.length ||
      rule.sourceIP?.length ||
      rule.sourcePort?.trim() ||
      rule.localPort?.trim() ||
      rule.network?.trim() ||
      rule.protocol?.length ||
      rule.user?.length ||
      rule.inboundTag?.length ||
      rule.vlessRoute?.trim() ||
      (rule.attrs && Object.keys(rule.attrs).length > 0),
  );
  if (!hasMatcher) {
    return tx(
      '路由规则至少需要设置一个匹配条件（域名/IP/端口/协议/入站/源IP等）',
      'Routing rule must have at least one matcher (domain/IP/port/protocol/inbound/sourceIP, etc.)',
    );
  }
  return null;
}
