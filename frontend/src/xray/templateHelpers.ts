import type { XrayOutbound, XrayRoutingBalancer, XrayRoutingRule } from '../api';
import { tr, type TxFn } from '../i18n';
import type { XrayTemplateState } from './types';

export const BITTORRENT_PROTOCOLS = ['bittorrent'];

export const directSettings: XrayOutbound = { tag: 'direct', protocol: 'freedom', settings: {} };
export const blockedSettings: XrayOutbound = { tag: 'blocked', protocol: 'blackhole', settings: {} };
export const ipv4Settings: XrayOutbound = {
  tag: 'IPv4',
  protocol: 'freedom',
  streamSettings: { sockopt: { domainStrategy: 'UseIPv4' } },
};

export function ruleGetter(
  t: XrayTemplateState | null,
  outboundTag: string,
  property: 'ip' | 'domain' | 'protocol',
): string[] {
  const rules = t?.routing?.rules;
  if (!Array.isArray(rules)) return [];
  const out: string[] = [];
  for (const rule of rules) {
    if (rule && rule.outboundTag === outboundTag && Array.isArray(rule[property])) {
      out.push(...(rule[property] as string[]));
    }
  }
  return out;
}

export function ruleSetter(
  t: XrayTemplateState,
  outboundTag: string,
  property: 'ip' | 'domain' | 'protocol',
  data: string[],
): void {
  if (!t.routing) t.routing = { rules: [] };
  if (!Array.isArray(t.routing.rules)) t.routing.rules = [];

  const clean = data.map((s) => s.trim()).filter(Boolean);
  const current = ruleGetter(t, outboundTag, property);
  if (current.length === 0) {
    if (clean.length > 0) {
      t.routing.rules.push({
        type: 'field',
        enabled: true,
        outboundTag,
        [property]: clean,
      });
    }
    return;
  }

  const next: XrayRoutingRule[] = [];
  let inserted = false;
  for (const rule of t.routing.rules) {
    const matches =
      rule &&
      Object.prototype.hasOwnProperty.call(rule, property) &&
      rule.outboundTag === outboundTag;
    if (matches) {
      if (!inserted && clean.length > 0) {
        next.push({ ...rule, [property]: clean });
        inserted = true;
      }
    } else {
      next.push(rule);
    }
  }
  t.routing.rules = next;
}

export function syncOutbound(t: XrayTemplateState, tag: string, preset: XrayOutbound): void {
  if (!Array.isArray(t.outbounds)) t.outbounds = [];
  const rules = t.routing?.rules || [];
  const hasRules = rules.some((r) => r?.outboundTag === tag);
  const idx = t.outbounds.findIndex((o) => o?.tag === tag);
  if (!hasRules && idx > 0) {
    // Only auto-remove if it's still an unused optional IPv4 outbound created by basic routing
    if (tag === 'IPv4') t.outbounds.splice(idx, 1);
  }
  if (hasRules && idx < 0) {
    t.outbounds.push(JSON.parse(JSON.stringify(preset)) as XrayOutbound);
  }
}

export function getDefaultOutboundTag(t: XrayTemplateState | null): string {
  const tag = t?.outbounds?.[0]?.tag;
  return typeof tag === 'string' && tag.length > 0 ? tag : 'direct';
}

export function setDefaultOutboundTag(t: XrayTemplateState, tag: string): void {
  if (!tag) return;
  if (!Array.isArray(t.outbounds)) t.outbounds = [];
  const idx = t.outbounds.findIndex((o) => o?.tag === tag);
  if (idx < 0) {
    if (tag === 'direct') {
      t.outbounds.unshift(JSON.parse(JSON.stringify(directSettings)) as XrayOutbound);
    } else if (tag === 'blocked') {
      t.outbounds.unshift(JSON.parse(JSON.stringify(blockedSettings)) as XrayOutbound);
    }
    return;
  }
  if (idx > 0) {
    const [moved] = t.outbounds.splice(idx, 1);
    t.outbounds.unshift(moved);
  }
}

export function propagateOutboundTagRename(
  t: XrayTemplateState,
  oldTag: string,
  newTag: string,
): void {
  if (!oldTag || !newTag || oldTag === newTag) return;

  if (Array.isArray(t.routing?.rules)) {
    for (const rule of t.routing.rules) {
      if (rule?.outboundTag === oldTag) rule.outboundTag = newTag;
    }
  }
  if (Array.isArray(t.routing?.balancers)) {
    for (const b of t.routing.balancers) {
      if (b.fallbackTag === oldTag) b.fallbackTag = newTag;
      if (Array.isArray(b.selector)) {
        b.selector = b.selector.map((sel) => (sel === oldTag ? newTag : sel));
      }
    }
  }
  if (Array.isArray(t.outbounds)) {
    for (const ob of t.outbounds) {
      const sockopt = (ob.streamSettings as Record<string, any> | undefined)?.sockopt as
        | { dialerProxy?: string }
        | undefined;
      if (sockopt?.dialerProxy === oldTag) sockopt.dialerProxy = newTag;
    }
  }
}

// ============================================================
// Balancers + Observatory / BurstObservatory + Loopback Helpers
// ============================================================

export const DEFAULT_OBSERVATORY = {
  subjectSelector: [] as string[],
  probeURL: 'https://www.google.com/generate_204',
  probeInterval: '1m',
  enableConcurrency: true,
};

export const DEFAULT_BURST_OBSERVATORY = {
  subjectSelector: [] as string[],
  pingConfig: {
    destination: 'https://www.google.com/generate_204',
    interval: '1m',
    connectivity: '',
    timeout: '5s',
    sampling: 2,
    httpMethod: 'HEAD',
  },
};

export function collectBalancerSelectors(list: XrayRoutingBalancer[]): string[] {
  const out = new Set<string>();
  list.forEach((b) => (b.selector || []).forEach((s) => s && out.add(s)));
  return [...out];
}

export function balancerRequiresBurstObservatory(b: XrayRoutingBalancer): boolean {
  const type = b.strategy?.type || 'random';
  return (
    type === 'leastLoad' ||
    ((type === 'random' || type === 'roundRobin') && Boolean(b.fallbackTag))
  );
}

export function syncObservatories(t: XrayTemplateState): void {
  const balancers = t.routing?.balancers || [];
  const leastPings = balancers.filter((b) => b.strategy?.type === 'leastPing');
  const required = balancers.filter(balancerRequiresBurstObservatory);

  if (required.length > 0) {
    delete t.observatory;
    if (!t.burstObservatory) {
      t.burstObservatory = JSON.parse(JSON.stringify(DEFAULT_BURST_OBSERVATORY)) as Record<string, any>;
    }
    t.burstObservatory.subjectSelector = collectBalancerSelectors([...required, ...leastPings]);
  } else {
    delete t.burstObservatory;
    if (leastPings.length > 0) {
      if (!t.observatory) {
        t.observatory = JSON.parse(JSON.stringify(DEFAULT_OBSERVATORY)) as Record<string, any>;
      }
      t.observatory.subjectSelector = collectBalancerSelectors(leastPings);
    } else {
      delete t.observatory;
    }
  }
}

const LOOPBACK_PREFIX = '_bl_';

export function isBalancerLoopbackTag(tag: string): boolean {
  return tag.startsWith(LOOPBACK_PREFIX);
}

export function loopbackTagFor(targetBalancerTag: string): string {
  return `${LOOPBACK_PREFIX}${targetBalancerTag}`;
}

export function balancerTagFromLoopback(loopbackTag: string): string | null {
  return isBalancerLoopbackTag(loopbackTag) ? loopbackTag.slice(LOOPBACK_PREFIX.length) : null;
}

export function resolveLoopbackFallback(t: XrayTemplateState, fallbackTag?: string): string {
  if (!fallbackTag || !isBalancerLoopbackTag(fallbackTag)) return fallbackTag || '';
  const rules = t.routing?.rules || [];
  for (const r of rules) {
    if (Array.isArray(r.inboundTag) && r.inboundTag.includes(fallbackTag) && r.balancerTag) {
      return r.balancerTag;
    }
  }
  return balancerTagFromLoopback(fallbackTag) || fallbackTag;
}

export function ensureBalancerLoopback(
  t: XrayTemplateState,
  targetBalancerTag: string,
  tx: TxFn = tr,
): void {
  const lbTag = loopbackTagFor(targetBalancerTag);
  if (!Array.isArray(t.outbounds)) t.outbounds = [];
  const existingIdx = t.outbounds.findIndex((o) => o.tag === lbTag);
  const newOutbound: XrayOutbound = {
    tag: lbTag,
    protocol: 'loopback',
    settings: { inboundTag: lbTag },
  };
  if (existingIdx >= 0) t.outbounds[existingIdx] = newOutbound;
  else t.outbounds.push(newOutbound);

  if (!t.routing) t.routing = { rules: [] };
  if (!Array.isArray(t.routing.rules)) t.routing.rules = [];

  const firstGeneral = t.routing.rules.findIndex(
    (r) => !Array.isArray(r.inboundTag) || r.inboundTag.length === 0,
  );
  const insertAt = firstGeneral >= 0 ? firstGeneral : t.routing.rules.length;

  const ruleIdx = t.routing.rules.findIndex(
    (r) => Array.isArray(r.inboundTag) && r.inboundTag.includes(lbTag),
  );
  if (ruleIdx >= 0) {
    const updated = { ...t.routing.rules[ruleIdx], balancerTag: targetBalancerTag };
    t.routing.rules.splice(ruleIdx, 1);
    t.routing.rules.splice(Math.min(insertAt, t.routing.rules.length), 0, updated);
  } else {
    t.routing.rules.splice(insertAt, 0, {
      type: 'field',
      enabled: true,
      comment: tx(`均衡回落 -> ${targetBalancerTag}`, `Balancer fallback -> ${targetBalancerTag}`),
      inboundTag: [lbTag],
      balancerTag: targetBalancerTag,
    });
  }
}

export function removeBalancerLoopbackIfOrphaned(
  t: XrayTemplateState,
  targetBalancerTag: string,
): void {
  const lbTag = loopbackTagFor(targetBalancerTag);
  const refs = (t.routing?.balancers || []).some((b) => b.fallbackTag === lbTag);
  if (refs) return;
  if (Array.isArray(t.outbounds)) {
    t.outbounds = t.outbounds.filter((o) => o.tag !== lbTag);
  }
  if (Array.isArray(t.routing?.rules)) {
    t.routing.rules = t.routing.rules.filter(
      (r) => !(Array.isArray(r.inboundTag) && r.inboundTag.includes(lbTag)),
    );
  }
}

export function propagateBalancerTagRename(
  t: XrayTemplateState,
  oldTag: string,
  newTag: string,
): void {
  if (!oldTag || !newTag || oldTag === newTag) return;
  const oldLb = loopbackTagFor(oldTag);
  const newLb = loopbackTagFor(newTag);

  if (Array.isArray(t.outbounds)) {
    for (const o of t.outbounds) {
      if (o.tag === oldLb) o.tag = newLb;
      if (o.settings && (o.settings as Record<string, any>).inboundTag === oldLb) {
        (o.settings as Record<string, any>).inboundTag = newLb;
      }
    }
  }
  if (Array.isArray(t.routing?.rules)) {
    for (const r of t.routing.rules) {
      if (Array.isArray(r.inboundTag)) {
        r.inboundTag = r.inboundTag.map((tag) => (tag === oldLb ? newLb : tag));
      }
      if (r.balancerTag === oldTag) r.balancerTag = newTag;
    }
  }
  if (Array.isArray(t.routing?.balancers)) {
    for (const b of t.routing.balancers) {
      if (b.fallbackTag === oldLb) b.fallbackTag = newLb;
    }
  }
}

export function findBalancerFallbackCycle(
  balancers: XrayRoutingBalancer[],
  sourceTag: string,
  candidateTargetTag: string,
): string[] | null {
  if (!sourceTag || !candidateTargetTag) return null;
  if (sourceTag === candidateTargetTag) return [sourceTag, candidateTargetTag];

  const graph = new Map<string, string>();
  for (const b of balancers) {
    if (!b.tag || !b.fallbackTag) continue;
    const target = balancerTagFromLoopback(b.fallbackTag);
    if (target) graph.set(b.tag, target);
  }
  graph.set(sourceTag, candidateTargetTag);

  const path: string[] = [sourceTag];
  const visited = new Set<string>([sourceTag]);
  let curr: string | undefined = candidateTargetTag;
  while (curr) {
    path.push(curr);
    if (visited.has(curr)) return path;
    visited.add(curr);
    curr = graph.get(curr);
  }
  return null;
}
