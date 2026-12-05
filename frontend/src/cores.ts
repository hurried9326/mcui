import type { CoreState, CoreType, InboundItem, NodeCore, NodeItem, ProtocolType } from './api';

export type TransportType = 'tcp' | 'ws' | 'grpc' | 'xhttp' | 'httpupgrade' | (string & {});
export type SecurityType = 'none' | 'tls' | 'reality';

export interface CoreProtocolOption {
  value: ProtocolType;
  label: string;
  usesTransport: boolean;
  usesSecurity: boolean;
}

export interface CoreOption {
  value: string;
  label: string;
}

export interface CoreFeatures {
  vlessEncryption: boolean;
  reality: boolean;
  ss2022: boolean;
  ss2022SingleUserChaCha: boolean;
  realityKeyGen: boolean;
  ss2022KeyGen: boolean;
  structuredProtocols: string[];
}

export interface CoreDescriptor {
  type: CoreType;
  name: string;
  fullName: string;
  shortTag: string;
  description: string;
  awaitingConfigHint: string;
  accentColor: string;
  accentBg: string;
  tagColor: string;
  protocols: CoreProtocolOption[];
  transports: CoreOption[];
  securities: CoreOption[];
  features: CoreFeatures;
}

const STANDARD_PROTOCOLS: CoreProtocolOption[] = [
  { value: 'vless', label: 'VLESS', usesTransport: true, usesSecurity: true },
  { value: 'trojan', label: 'Trojan', usesTransport: true, usesSecurity: true },
  { value: 'vmess', label: 'VMess', usesTransport: true, usesSecurity: true },
  { value: 'shadowsocks', label: 'Shadowsocks', usesTransport: false, usesSecurity: false },
];

const SINGBOX_PROTOCOLS: CoreProtocolOption[] = [
  { value: 'hysteria2', label: 'Hysteria 2', usesTransport: false, usesSecurity: true },
  { value: 'tuic', label: 'TUIC v5', usesTransport: false, usesSecurity: true },
  { value: 'anytls', label: 'AnyTLS', usesTransport: false, usesSecurity: true },
  { value: 'vless', label: 'VLESS', usesTransport: true, usesSecurity: true },
  { value: 'shadowsocks', label: 'Shadowsocks', usesTransport: false, usesSecurity: false },
  { value: 'trojan', label: 'Trojan', usesTransport: true, usesSecurity: true },
  { value: 'vmess', label: 'VMess', usesTransport: true, usesSecurity: true },
  { value: 'naive', label: 'NaiveProxy', usesTransport: false, usesSecurity: true },
];

const CORE_ORDER: string[] = ['xray', 'sing-box', 'mita'];

const DEFAULT_AWAITING_CONFIG_HINT = '当前节点暂无启用中的入站配置，添加并启用入站后将自动启动';

const CORE_DESCRIPTORS: Record<string, CoreDescriptor> = {
  xray: {
    type: 'xray',
    name: 'Xray',
    fullName: 'Xray-core',
    shortTag: 'X',
    description: 'XTLS / REALITY / XHTTP 全协议代理内核',
    awaitingConfigHint: DEFAULT_AWAITING_CONFIG_HINT,
    accentColor: '#2563eb',
    accentBg: 'rgba(37, 99, 235, 0.12)',
    tagColor: 'geekblue',
    protocols: STANDARD_PROTOCOLS,
    transports: [
      { value: 'tcp', label: 'TCP (Raw)' },
      { value: 'ws', label: 'WebSocket (WS)' },
      { value: 'grpc', label: 'gRPC' },
      { value: 'xhttp', label: 'XHTTP (SplitHTTP)' },
      { value: 'httpupgrade', label: 'HTTPUpgrade' },
    ],
    securities: [
      { value: 'reality', label: 'REALITY (免证书推荐)' },
      { value: 'tls', label: 'TLS' },
      { value: 'none', label: '无加密 (None)' },
    ],
    features: {
      vlessEncryption: true,
      reality: true,
      ss2022: true,
      ss2022SingleUserChaCha: true,
      realityKeyGen: true,
      ss2022KeyGen: true,
      structuredProtocols: ['vless', 'trojan', 'vmess', 'shadowsocks'],
    },
  },
  'sing-box': {
    type: 'sing-box',
    name: 'sing-box',
    fullName: 'sing-box',
    shortTag: 'S',
    description: 'Hysteria 2 / TUIC / AnyTLS / REALITY 通用内核',
    awaitingConfigHint: DEFAULT_AWAITING_CONFIG_HINT,
    accentColor: '#0891b2',
    accentBg: 'rgba(8, 145, 178, 0.12)',
    tagColor: 'cyan',
    protocols: SINGBOX_PROTOCOLS,
    transports: [
      { value: 'tcp', label: 'TCP' },
      { value: 'ws', label: 'WebSocket (WS)' },
      { value: 'grpc', label: 'gRPC' },
      { value: 'httpupgrade', label: 'HTTPUpgrade' },
    ],
    securities: [
      { value: 'reality', label: 'REALITY' },
      { value: 'tls', label: 'TLS' },
      { value: 'none', label: '无加密 (None)' },
    ],
    features: {
      vlessEncryption: false,
      reality: true,
      ss2022: true,
      ss2022SingleUserChaCha: true,
      realityKeyGen: true,
      ss2022KeyGen: true,
      structuredProtocols: ['hysteria2', 'tuic', 'anytls', 'vless', 'shadowsocks', 'trojan', 'vmess', 'naive'],
    },
  },
  mita: {
    type: 'mita',
    name: 'Mieru',
    fullName: 'Mieru (mita)',
    shortTag: 'M',
    description: 'Mieru 高隐蔽传输代理内核',
    awaitingConfigHint: '当前节点暂无启用中的入站配置或活跃客户端，添加入站并绑定有效客户端后将自动启动',
    accentColor: '#7c3aed',
    accentBg: 'rgba(124, 58, 237, 0.12)',
    tagColor: 'purple',
    protocols: [{ value: 'mieru', label: 'Mieru', usesTransport: false, usesSecurity: false }],
    transports: [{ value: 'tcp', label: 'TCP' }, { value: 'udp', label: 'UDP' }],
    securities: [{ value: 'none', label: '内置加密 (Native)' }],
    features: {
      vlessEncryption: false,
      reality: false,
      ss2022: false,
      ss2022SingleUserChaCha: false,
      realityKeyGen: false,
      ss2022KeyGen: false,
      structuredProtocols: ['mieru'],
    },
  },
};

export function getCoreDescriptor(coreType?: CoreType | null): CoreDescriptor {
  const key = (coreType || '').trim();
  if (key && CORE_DESCRIPTORS[key]) {
    return CORE_DESCRIPTORS[key];
  }
  const label = key || 'unknown';
  return {
    type: label,
    name: label,
    fullName: label,
    shortTag: label.slice(0, 1).toUpperCase() || 'C',
    description: '扩展代理内核插槽',
    awaitingConfigHint: DEFAULT_AWAITING_CONFIG_HINT,
    accentColor: '#6366f1',
    accentBg: 'rgba(99, 102, 241, 0.12)',
    tagColor: 'blue',
    protocols: STANDARD_PROTOCOLS,
    transports: [
      { value: 'tcp', label: 'TCP' },
      { value: 'ws', label: 'WebSocket (WS)' },
      { value: 'grpc', label: 'gRPC' },
    ],
    securities: [
      { value: 'tls', label: 'TLS' },
      { value: 'reality', label: 'REALITY' },
      { value: 'none', label: '无加密 (None)' },
    ],
    features: {
      vlessEncryption: false,
      reality: true,
      ss2022: true,
      ss2022SingleUserChaCha: false,
      realityKeyGen: true,
      ss2022KeyGen: true,
      structuredProtocols: ['vless', 'trojan', 'vmess', 'shadowsocks'],
    },
  };
}

export interface CoreStateMeta {
  label: string;
  tagColor: string;
  dotClass: string;
}

export const CORE_STATE_META: Record<CoreState, CoreStateMeta> = {
  running: { label: '运行中', tagColor: 'success', dotClass: 'mcui-dot-online' },
  stopped: { label: '已停止', tagColor: 'default', dotClass: 'mcui-dot-offline' },
  installing: { label: '安装中', tagColor: 'processing', dotClass: 'mcui-dot-processing' },
  error: { label: '异常', tagColor: 'error', dotClass: 'mcui-dot-error' },
  uninstalled: { label: '未安装', tagColor: 'default', dotClass: 'mcui-dot-offline' },
};

export interface CoreDisplayState extends CoreStateMeta {
  awaitingConfig: boolean;
  hint?: string;
}

export function getCoreStateMeta(state?: CoreState): CoreStateMeta {
  return (state && CORE_STATE_META[state]) || CORE_STATE_META.uninstalled;
}

export function isCoreAwaitingConfig(
  core?: Pick<NodeCore, 'installed' | 'state' | 'errorMsg' | 'configHash'> | null,
): boolean {
  return Boolean(
    core?.installed &&
      core.state === 'stopped' &&
      !core.errorMsg &&
      (!core.configHash || core.configHash === 'empty'),
  );
}

export function getCoreDisplayState(
  core?: Pick<NodeCore, 'coreType' | 'installed' | 'state' | 'errorMsg' | 'configHash'> | null,
): CoreDisplayState {
  if (core && isCoreAwaitingConfig(core)) {
    return {
      label: '待配置',
      tagColor: 'warning',
      dotClass: 'mcui-dot-warn',
      awaitingConfig: true,
      hint: getCoreDescriptor(core.coreType).awaitingConfigHint,
    };
  }
  return {
    ...getCoreStateMeta(core?.state),
    awaitingConfig: false,
  };
}

export function compareCoreType(a: string, b: string): number {
  const ia = CORE_ORDER.indexOf(a);
  const ib = CORE_ORDER.indexOf(b);
  if (ia !== -1 && ib !== -1) return ia - ib;
  if (ia !== -1) return -1;
  if (ib !== -1) return 1;
  return a.localeCompare(b);
}

export function sortNodeCores(cores?: NodeCore[] | null): NodeCore[] {
  if (!cores?.length) return [];
  return [...cores].sort((a, b) => {
    const score = (c: NodeCore) => (c.installed ? 0 : c.state === 'installing' || c.state === 'error' ? 1 : 2);
    const diff = score(a) - score(b);
    return diff !== 0 ? diff : compareCoreType(a.coreType, b.coreType);
  });
}

export function getInstalledCores(node?: NodeItem | null): NodeCore[] {
  return sortNodeCores(node?.cores).filter((c) => c.installed);
}

export function getVisibleNodeCores(cores?: NodeCore[] | null): NodeCore[] {
  return sortNodeCores(cores).filter((c) => c.installed || c.state === 'installing' || c.state === 'error');
}

export function getKnownCoreTypes(nodes: NodeItem[], inbounds: InboundItem[]): CoreType[] {
  const set = new Set<string>();
  for (const n of nodes) {
    for (const c of n.cores ?? []) {
      if (c.coreType) set.add(c.coreType);
    }
  }
  for (const ib of inbounds) {
    if (ib.coreType) set.add(ib.coreType);
  }
  if (set.size === 0) {
    set.add('xray');
  }
  return Array.from(set).sort(compareCoreType);
}

export function formatProtocolLabel(protocol: string): string {
  const map: Record<string, string> = {
    vless: 'VLESS',
    vmess: 'VMess',
    trojan: 'Trojan',
    shadowsocks: 'Shadowsocks',
    hysteria2: 'Hysteria2',
    tuic: 'TUIC',
    anytls: 'AnyTLS',
    naive: 'NaiveProxy',
    mieru: 'Mieru',
  };
  return map[protocol.toLowerCase()] || protocol.toUpperCase();
}
