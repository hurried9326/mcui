import { tr, type TxFn } from '../i18n';
import type { SingboxOutbound, SingboxRouteRule, SingboxTemplateState } from './types';

export function makeUniqueTag(base: string, existing: Iterable<string>): string {
  const used = new Set(existing);
  const clean = (base || 'outbound').trim() || 'outbound';
  if (!used.has(clean)) return clean;
  let i = 2;
  while (used.has(`${clean}-${i}`)) i += 1;
  return `${clean}-${i}`;
}

export function isGroupOutbound(ob: SingboxOutbound): boolean {
  return ob.type === 'urltest' || ob.type === 'selector';
}

export function getAllTargetTags(t: SingboxTemplateState): string[] {
  const tags = [
    ...t.outbounds.map((o) => o.tag),
    ...t.endpoints.map((e) => e.tag),
  ].filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0);
  return Array.from(new Set(tags));
}

export function findTagReferences(t: SingboxTemplateState, tag: string, tx: TxFn = tr): string[] {
  if (!tag) return [];
  const found: string[] = [];
  if (t.route.final === tag) found.push(tx('默认出站 (route.final)', 'Default Outbound (route.final)'));
  (t.route.rules || []).forEach((rule, idx) => {
    if (rule.outbound === tag) found.push(tx(`路由规则 #${idx + 1}`, `Route Rule #${idx + 1}`));
  });
  t.outbounds.forEach((ob) => {
    if (ob.tag === tag) return;
    if (ob.detour === tag) found.push(tx(`出站 ${ob.tag} 的上游 detour`, `Upstream detour of outbound ${ob.tag}`));
    if (Array.isArray(ob.outbounds) && ob.outbounds.includes(tag)) {
      found.push(tx(`出站组 ${ob.tag}`, `Outbound group ${ob.tag}`));
    }
  });
  t.endpoints.forEach((ep) => {
    if (ep.tag !== tag && ep.detour === tag) found.push(tx(`端点 ${ep.tag} 的上游 detour`, `Upstream detour of endpoint ${ep.tag}`));
  });
  t.ruleSet.forEach((rs) => {
    if (rs.download_detour === tag) found.push(tx(`规则集 ${rs.tag} 的下载出站`, `Download outbound of rule set ${rs.tag}`));
  });
  (t.dns.servers || []).forEach((srv) => {
    if (srv.detour === tag) found.push(tx(`DNS 服务器 ${srv.tag} 的 detour`, `Detour of DNS server ${srv.tag}`));
  });
  return Array.from(new Set(found));
}

export function propagateTagRename(t: SingboxTemplateState, oldTag: string, newTag: string): void {
  if (!oldTag || !newTag || oldTag === newTag) return;
  if (t.route.final === oldTag) t.route.final = newTag;
  for (const rule of t.route.rules || []) {
    if (rule.outbound === oldTag) rule.outbound = newTag;
  }
  for (const ob of t.outbounds) {
    if (ob.detour === oldTag) ob.detour = newTag;
    if (Array.isArray(ob.outbounds)) {
      ob.outbounds = ob.outbounds.map((item) => (item === oldTag ? newTag : item));
    }
  }
  for (const ep of t.endpoints) {
    if (ep.detour === oldTag) ep.detour = newTag;
  }
  for (const rs of t.ruleSet) {
    if (rs.download_detour === oldTag) rs.download_detour = newTag;
  }
  for (const srv of t.dns.servers || []) {
    if (srv.detour === oldTag) srv.detour = newTag;
  }
}

export function setDefaultOutboundTag(t: SingboxTemplateState, tag: string): void {
  t.route.final = tag;
  const idx = t.outbounds.findIndex((o) => o.tag === tag);
  if (idx > 0) {
    const [item] = t.outbounds.splice(idx, 1);
    t.outbounds.unshift(item);
  }
}

export function summarizeOutbound(ob: SingboxOutbound, tx: TxFn = tr): string {
  const type = (ob.type || '').toLowerCase();
  if (type === 'direct') return tx('直连出口 (direct)', 'Direct Exit (direct)');
  if (type === 'block') return tx('阻断连接 (block)', 'Block Connection (block)');
  if (type === 'urltest' || type === 'selector') {
    const count = Array.isArray(ob.outbounds) ? ob.outbounds.length : 0;
    return `${type === 'urltest' ? tx('自动测速组', 'Auto URLTest Group') : tx('手动策略组', 'Manual Selector Group')} (${tx(`${count} 个成员`, `${count} members`)})`;
  }
  const parts: string[] = [];
  if (ob.server) {
    parts.push(ob.server_port ? `${ob.server}:${ob.server_port}` : String(ob.server));
  }
  if (ob.method) parts.push(String(ob.method));
  if (ob.transport?.type) parts.push(String(ob.transport.type));
  if (ob.tls?.enabled) {
    parts.push(ob.tls.reality?.enabled ? 'REALITY' : 'TLS');
  }
  if (ob.detour) parts.push(`via ${ob.detour}`);
  return parts.join(' · ') || '-';
}

export function summarizeRouteRule(rule: SingboxRouteRule, tx: TxFn = tr): string {
  const parts: string[] = [];
  if (rule.invert) parts.push(tx('[反选]', '[Invert]'));
  if (Array.isArray(rule.inbound) && rule.inbound.length > 0) {
    parts.push(`${tx('入站', 'Inbound')}: ${rule.inbound.join(', ')}`);
  }
  if (Array.isArray(rule.auth_user) && rule.auth_user.length > 0) {
    parts.push(`${tx('用户', 'User')}: ${rule.auth_user.join(', ')}`);
  }
  if (Array.isArray(rule.protocol) && rule.protocol.length > 0) {
    parts.push(`${tx('协议', 'Protocol')}: ${rule.protocol.join(', ')}`);
  }
  if (Array.isArray(rule.network) && rule.network.length > 0) {
    parts.push(`${tx('网络', 'Network')}: ${rule.network.join(', ')}`);
  }
  if (Array.isArray(rule.rule_set) && rule.rule_set.length > 0) {
    parts.push(`${tx('规则集', 'Rule Set')}: ${rule.rule_set.join(', ')}`);
  }
  const domains = [
    ...(Array.isArray(rule.domain) ? rule.domain : []),
    ...(Array.isArray(rule.domain_suffix) ? rule.domain_suffix.map((d) => `*.${d}`) : []),
    ...(Array.isArray(rule.domain_keyword) ? rule.domain_keyword.map((d) => `*${d}*`) : []),
  ];
  if (domains.length > 0) {
    parts.push(`${tx('域名', 'Domain')}: ${domains.slice(0, 3).join(', ')}${domains.length > 3 ? ` (+${domains.length - 3})` : ''}`);
  }
  if (Array.isArray(rule.ip_cidr) && rule.ip_cidr.length > 0) {
    parts.push(`IP: ${rule.ip_cidr.slice(0, 2).join(', ')}${rule.ip_cidr.length > 2 ? ` (+${rule.ip_cidr.length - 2})` : ''}`);
  }
  if (Array.isArray(rule.source_ip_cidr) && rule.source_ip_cidr.length > 0) {
    parts.push(`${tx('源IP', 'Src IP')}: ${rule.source_ip_cidr.slice(0, 2).join(', ')}`);
  }
  if (rule.ip_is_private) parts.push(tx('私有 IP', 'Private IP'));
  if (Array.isArray(rule.port) && rule.port.length > 0) parts.push(`${tx('端口', 'Port')}: ${rule.port.join(',')}`);
  if (Array.isArray(rule.port_range) && rule.port_range.length > 0) {
    parts.push(`${tx('端口段', 'Port Range')}: ${rule.port_range.join(',')}`);
  }
  if (parts.length === 0) return tx('全部流量 (All)', 'All Traffic (All)');
  return parts.join(' | ');
}

export function parseCommaOrLineList(raw?: string | string[]): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
