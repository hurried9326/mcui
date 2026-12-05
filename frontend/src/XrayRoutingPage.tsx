import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  BranchesOutlined,
  CloudDownloadOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ImportOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  StarOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  apiRequest,
  copyToClipboard,
  type ClientItem,
  type ConfigSyncResult,
  type InboundItem,
  type NodeXrayConfigView,
  type OutboundProbeResult,
  type ShareLinkItem,
  type SubscriptionBundle,
  type XrayOutbound,
} from './api';
import type { RoutingEditorProps } from './RoutingPage';
import BalancersSection from './xray/BalancersSection';
import DnsSection from './xray/DnsSection';
import { makeUniqueTag, summarizeOutbound } from './xray/outboundAdapter';
import { parseBatchShareLinks, parseShareLinkToOutbound } from './xray/outboundLinkParser';
import OutboundModal from './xray/OutboundModal';
import RoutingSection from './xray/RoutingSection';
import {
  isBalancerLoopbackTag,
  propagateOutboundTagRename,
  setDefaultOutboundTag,
} from './xray/templateHelpers';
import type { XrayTemplateState } from './xray/types';

const { Text } = Typography;

type JsonSectionKey =
  | 'all'
  | 'outbounds'
  | 'routing'
  | 'dns'
  | 'fakedns'
  | 'observatory'
  | 'burstObservatory'
  | 'reverse';

const JSON_SECTION_OPTIONS: { value: JsonSectionKey; label: string }[] = [
  { value: 'all', label: '完整配置模板 (Template)' },
  { value: 'outbounds', label: '出站列表 (outbounds)' },
  { value: 'routing', label: '路由规则 (routing)' },
  { value: 'dns', label: 'DNS 配置 (dns)' },
  { value: 'fakedns', label: 'FakeDNS 池 (fakedns)' },
  { value: 'observatory', label: 'Observatory' },
  { value: 'burstObservatory', label: 'BurstObservatory' },
  { value: 'reverse', label: 'Reverse 反向代理' },
];

const PROTOCOL_COLOR: Record<string, string> = {
  vless: 'blue',
  vmess: 'cyan',
  trojan: 'purple',
  shadowsocks: 'geekblue',
  hysteria: 'magenta',
  wireguard: 'orange',
  freedom: 'green',
  blackhole: 'red',
  socks: 'gold',
  http: 'gold',
  dns: 'lime',
  loopback: 'default',
};

function showXraySyncResult(result: ConfigSyncResult, okMsg: string, pendingPrefix: string) {
  if (result.syncStatus === 'pending') {
    const details = result.syncErrors?.join('；');
    message.warning(`${pendingPrefix}${details ? `：${details}` : ''}`, 8);
    return;
  }
  message.success(okMsg);
}

function templateFromConfig(cfg: NodeXrayConfigView): XrayTemplateState {
  const rt = cfg.routing && typeof cfg.routing === 'object' ? cfg.routing : { domainStrategy: 'AsIs', rules: [] };
  const state: XrayTemplateState = {
    outbounds: Array.isArray(cfg.outbounds) ? cfg.outbounds : [],
    routing: {
      ...rt,
      domainStrategy: rt.domainStrategy || 'AsIs',
      rules: Array.isArray(rt.rules) ? rt.rules : [],
    },
  };
  if (cfg.dns && typeof cfg.dns === 'object') state.dns = cfg.dns;
  if (Array.isArray(cfg.fakedns) && cfg.fakedns.length > 0) state.fakedns = cfg.fakedns;
  if (cfg.observatory && typeof cfg.observatory === 'object') state.observatory = cfg.observatory;
  if (cfg.burstObservatory && typeof cfg.burstObservatory === 'object') {
    state.burstObservatory = cfg.burstObservatory;
  }
  if (cfg.reverse && typeof cfg.reverse === 'object') state.reverse = cfg.reverse;
  return state;
}

function serializeSection(t: XrayTemplateState, key: JsonSectionKey): string {
  if (key === 'all') return JSON.stringify(t, null, 2);
  if (key === 'outbounds') return JSON.stringify(t.outbounds, null, 2);
  if (key === 'routing') return JSON.stringify(t.routing, null, 2);
  const val = t[key];
  return val !== undefined ? JSON.stringify(val, null, 2) : key === 'fakedns' ? '[]' : '{}';
}

function applySectionJson(
  t: XrayTemplateState,
  key: JsonSectionKey,
  rawText: string,
): XrayTemplateState {
  const parsed = JSON.parse(rawText || (key === 'outbounds' || key === 'fakedns' ? '[]' : '{}'));
  if (key === 'all') {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('完整模板必须是 JSON 对象');
    }
    if (!Array.isArray(parsed.outbounds)) {
      throw new Error('模板必须包含 outbounds 数组');
    }
    if (!parsed.routing || typeof parsed.routing !== 'object' || Array.isArray(parsed.routing)) {
      throw new Error('模板必须包含 routing 对象');
    }
    return {
      outbounds: parsed.outbounds,
      routing: {
        ...parsed.routing,
        domainStrategy: parsed.routing.domainStrategy || 'AsIs',
        rules: Array.isArray(parsed.routing.rules) ? parsed.routing.rules : [],
      },
      ...(parsed.dns && typeof parsed.dns === 'object' ? { dns: parsed.dns } : {}),
      ...(Array.isArray(parsed.fakedns) && parsed.fakedns.length > 0
        ? { fakedns: parsed.fakedns }
        : {}),
      ...(parsed.observatory && typeof parsed.observatory === 'object'
        ? { observatory: parsed.observatory }
        : {}),
      ...(parsed.burstObservatory && typeof parsed.burstObservatory === 'object'
        ? { burstObservatory: parsed.burstObservatory }
        : {}),
      ...(parsed.reverse && typeof parsed.reverse === 'object' ? { reverse: parsed.reverse } : {}),
    };
  }

  const next = JSON.parse(JSON.stringify(t)) as XrayTemplateState;
  if (key === 'outbounds') {
    if (!Array.isArray(parsed)) throw new Error('outbounds 必须是 JSON 数组');
    next.outbounds = parsed;
    return next;
  }
  if (key === 'routing') {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('routing 必须是 JSON 对象');
    }
    next.routing = {
      ...parsed,
      domainStrategy: parsed.domainStrategy || 'AsIs',
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
    };
    return next;
  }
  if (key === 'fakedns') {
    if (!Array.isArray(parsed)) throw new Error('fakedns 必须是 JSON 数组');
    if (parsed.length === 0) delete next.fakedns;
    else next.fakedns = parsed;
    return next;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${key} 必须是 JSON 对象`);
  }
  if (Object.keys(parsed).length === 0) delete next[key];
  else next[key] = parsed;
  return next;
}

export default function XrayRoutingPage({
  nodeId: selectedNodeId,
  nodes,
  selectors,
  onDirtyChange,
}: RoutingEditorProps) {
  const qc = useQueryClient();

  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');
  const [activeTab, setActiveTab] = useState<'outbounds' | 'routing' | 'balancers' | 'dns'>(
    'outbounds',
  );
  const [template, setTemplate] = useState<XrayTemplateState>({
    outbounds: [],
    routing: { domainStrategy: 'AsIs', rules: [] },
  });
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // Advanced JSON view state
  const [jsonSection, setJsonSection] = useState<JsonSectionKey>('all');
  const [advancedJsonText, setAdvancedJsonText] = useState('');

  // Outbound modal
  const [outboundModalOpen, setOutboundModalOpen] = useState(false);
  const [outboundModalMode, setOutboundModalMode] = useState<'add' | 'edit'>('add');
  const [editingObIdx, setEditingObIdx] = useState<number | null>(null);

  // Batch share link import modal
  const [batchLinkOpen, setBatchLinkOpen] = useState(false);
  const [batchLinkText, setBatchLinkText] = useState('');
  const [batchDefaultDialer, setBatchDefaultDialer] = useState<string | undefined>(undefined);

  // Outbound JSON import modal
  const [jsonImportOpen, setJsonImportOpen] = useState(false);
  const [jsonImportMode, setJsonImportMode] = useState<'append' | 'replace'>('append');
  const [jsonImportText, setJsonImportText] = useState('');

  // Panel node inbound import modal
  const [nodeImportOpen, setNodeImportOpen] = useState(false);
  const [selectedImportClientId, setSelectedImportClientId] = useState<number | undefined>(
    undefined,
  );
  const [selectedLinkKeys, setSelectedLinkKeys] = useState<string[]>([]);

  // Outbound connectivity / latency probing
  const [probeMode, setProbeMode] = useState<'tcp' | 'http'>('tcp');
  const [probeResults, setProbeResults] = useState<Record<string, OutboundProbeResult>>({});
  const [probingTags, setProbingTags] = useState<string[]>([]);

  useEffect(() => {
    setProbeResults({});
    setProbingTags([]);
  }, [selectedNodeId]);

  const probeOutbounds = async (tags?: string[]) => {
    if (!selectedNodeId) return;
    if (dirty) {
      message.warning('当前存在未保存的出站改动，测速基于已保存配置执行，请先保存以测试最新修改');
    }
    const targetTags = tags && tags.length > 0 ? tags : outbounds.map((o) => o.tag);
    setProbingTags((prev) => Array.from(new Set([...prev, ...targetTags])));
    try {
      const list = await apiRequest<OutboundProbeResult[]>(`/api/nodes/${selectedNodeId}/probe-outbounds`, {
        method: 'POST',
        body: JSON.stringify({ coreType: 'xray', tags: tags || [], mode: probeMode }),
      });
      setProbeResults((prev) => {
        const next = { ...prev };
        for (const item of list) next[item.tag] = item;
        return next;
      });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '出站测速失败');
    } finally {
      setProbingTags((prev) => prev.filter((t) => !targetTags.includes(t)));
    }
  };

  const { data: inbounds = [] } = useQuery({
    queryKey: ['inbounds'],
    queryFn: () => apiRequest<InboundItem[]>('/api/inbounds'),
  });

  const { data: clients = [] } = useQuery({
    queryKey: ['clients'],
    queryFn: () => apiRequest<ClientItem[]>('/api/clients'),
  });

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  const selectedNodeXraySlot = useMemo(
    () => selectedNode?.cores?.find((c) => c.coreType === 'xray'),
    [selectedNode],
  );

  const nodeXrayInbounds = useMemo(
    () => inbounds.filter((ib) => ib.nodeId === selectedNodeId && ib.coreType === 'xray'),
    [inbounds, selectedNodeId],
  );

  const inboundTagOptions = useMemo(
    () =>
      nodeXrayInbounds.map((ib) => ({
        value: ib.tag,
        label: `${ib.tag} (${ib.protocol}:${ib.port}${ib.remark ? ` · ${ib.remark}` : ''})`,
      })),
    [nodeXrayInbounds],
  );

  const clientEmailOptions = useMemo(
    () => clients.map((c) => ({ label: c.email, value: c.email })),
    [clients],
  );

  const {
    data: configData,
    isLoading: configLoading,
    refetch: refetchConfig,
  } = useQuery({
    queryKey: ['node-xray-config', selectedNodeId],
    queryFn: () => apiRequest<NodeXrayConfigView>(`/api/nodes/${selectedNodeId}/xray-config`),
    enabled: selectedNodeId > 0,
  });

  const { data: importClientLinks, isFetching: importLinksLoading } = useQuery({
    queryKey: ['client-links', selectedImportClientId],
    queryFn: () => apiRequest<SubscriptionBundle>(`/api/clients/${selectedImportClientId}/links`),
    enabled: nodeImportOpen && Boolean(selectedImportClientId),
  });

  useEffect(() => {
    if (!configData) return;
    const next = templateFromConfig(configData);
    setTemplate(next);
    setAdvancedJsonText(serializeSection(next, jsonSection));
    setDirty(false);
  }, [configData]);

  const mutateTemplate = useCallback((mutator: (draft: XrayTemplateState) => void) => {
    setTemplate((prev) => {
      const draft = JSON.parse(JSON.stringify(prev)) as XrayTemplateState;
      mutator(draft);
      return draft;
    });
    setDirty(true);
  }, []);

  const handleViewModeChange = (nextMode: 'visual' | 'json') => {
    if (nextMode === viewMode) return;
    if (nextMode === 'json') {
      setAdvancedJsonText(serializeSection(template, jsonSection));
      setViewMode('json');
      return;
    }
    try {
      const updated = applySectionJson(template, jsonSection, advancedJsonText);
      setTemplate(updated);
      setViewMode('visual');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'JSON 语法无效，无法切换视图');
    }
  };

  const handleJsonSectionChange = (nextSection: JsonSectionKey) => {
    try {
      const updated = applySectionJson(template, jsonSection, advancedJsonText);
      setTemplate(updated);
      setJsonSection(nextSection);
      setAdvancedJsonText(serializeSection(updated, nextSection));
    } catch (err) {
      message.error(err instanceof Error ? err.message : '当前编辑区的 JSON 语法无效，请先修正');
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      let payload = template;
      if (viewMode === 'json') {
        payload = applySectionJson(template, jsonSection, advancedJsonText);
        setTemplate(payload);
      }
      return apiRequest<NodeXrayConfigView>(`/api/nodes/${selectedNodeId}/xray-config`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (res) => {
      qc.setQueryData(['node-xray-config', selectedNodeId], res);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      setDirty(false);
      showXraySyncResult(
        res,
        'Xray 出站、路由与高级配置已保存并下发至节点',
        '配置已保存到主控，但节点暂未生效',
      );
    },
    onError: (e: Error) => message.error(e.message),
  });

  const resetMutation = useMutation({
    mutationFn: () =>
      apiRequest<NodeXrayConfigView>(`/api/nodes/${selectedNodeId}/xray-config`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      qc.setQueryData(['node-xray-config', selectedNodeId], res);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      setDirty(false);
      showXraySyncResult(
        res,
        '已恢复内置默认出站与路由配置并同步',
        '已恢复默认配置，但节点暂未生效',
      );
    },
    onError: (e: Error) => message.error(e.message),
  });

  const outbounds = template.outbounds || [];
  const rules = template.routing?.rules || [];
  const balancers = template.routing?.balancers || [];
  const existingOutboundTags = useMemo(() => outbounds.map((o) => o.tag), [outbounds]);

  const outboundReferences = (tag: string) => {
    const refs: string[] = [];
    (template.routing?.rules || []).forEach((rule, i) => {
      if (rule.outboundTag === tag) refs.push(`路由规则 ${i + 1}`);
    });
    (template.routing?.balancers || []).forEach((balancer) => {
      if (balancer.fallbackTag === tag) refs.push(`均衡器 ${balancer.tag} 的回退目标`);
      if (balancer.selector?.some((selector) => tag.startsWith(selector))) refs.push(`均衡器 ${balancer.tag} 的选择器`);
    });
    template.outbounds.forEach((outbound) => {
      const sockopt = outbound.streamSettings?.sockopt as { dialerProxy?: string } | undefined;
      if (sockopt?.dialerProxy === tag) refs.push(`出站 ${outbound.tag} 的链式代理`);
    });
    return refs;
  };

  const handleSaveOutbound = (nextOb: XrayOutbound) => {
    const previousTag = editingObIdx === null ? undefined : template.outbounds[editingObIdx]?.tag;
    if (previousTag && previousTag !== nextOb.tag) {
      const refs = outboundReferences(previousTag);
      if (refs.length && !window.confirm(`修改标签会影响以下引用，确认继续？\n${refs.join('\n')}`)) return;
    }
    mutateTemplate((draft) => {
      if (outboundModalMode === 'add' || editingObIdx === null) {
        draft.outbounds.push(nextOb);
        return;
      }
      const prevTag = draft.outbounds[editingObIdx]?.tag;
      draft.outbounds[editingObIdx] = nextOb;
      if (prevTag && prevTag !== nextOb.tag) {
        propagateOutboundTagRename(draft, prevTag, nextOb.tag);
      }
    });
    setOutboundModalOpen(false);
    message.success(outboundModalMode === 'add' ? `已添加出站 "${nextOb.tag}"` : `已更新出站 "${nextOb.tag}"`);
  };

  const handleBatchShareImport = () => {
    const { outbounds: parsed, errors } = parseBatchShareLinks(batchLinkText);
    if (parsed.length === 0) {
      message.error(errors[0] || '未能解析出有效出站配置');
      return;
    }
    mutateTemplate((draft) => {
      const usedTags = new Set(draft.outbounds.map((o) => o.tag));
      for (const item of parsed) {
        const cloned = JSON.parse(JSON.stringify(item)) as XrayOutbound;
        cloned.tag = makeUniqueTag(cloned.tag, usedTags);
        usedTags.add(cloned.tag);
        if (batchDefaultDialer?.trim() && batchDefaultDialer.trim() !== cloned.tag) {
          cloned.streamSettings = {
            ...(cloned.streamSettings || {}),
            sockopt: {
              ...((cloned.streamSettings as Record<string, any> | undefined)?.sockopt || {}),
              dialerProxy: batchDefaultDialer.trim(),
            },
          };
        }
        draft.outbounds.push(cloned);
      }
    });
    setBatchLinkOpen(false);
    setBatchLinkText('');
    setBatchDefaultDialer(undefined);
    if (errors.length > 0) {
      message.warning(`已导入 ${parsed.length} 个出站；另有 ${errors.length} 行解析失败：${errors[0]}`, 6);
    } else {
      message.success(`成功导入 ${parsed.length} 个出站节点`);
    }
  };

  const handleOutboundJsonImport = () => {
    try {
      const parsed = JSON.parse(jsonImportText);
      const list: XrayOutbound[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? [parsed as XrayOutbound]
          : [];
      if (list.length === 0) throw new Error('请输入出站 JSON 对象或数组');
      for (const ob of list) {
        if (!ob?.tag || !ob?.protocol) throw new Error('每个出站对象必须包含 tag 和 protocol');
        if (ob.tag === 'mcui-api') throw new Error('不能使用保留标签 mcui-api');
      }
      mutateTemplate((draft) => {
        if (jsonImportMode === 'replace') {
          draft.outbounds = list;
          return;
        }
        const usedTags = new Set(draft.outbounds.map((o) => o.tag));
        for (const item of list) {
          const cloned = JSON.parse(JSON.stringify(item)) as XrayOutbound;
          cloned.tag = makeUniqueTag(cloned.tag, usedTags);
          usedTags.add(cloned.tag);
          draft.outbounds.push(cloned);
        }
      });
      setJsonImportOpen(false);
      setJsonImportText('');
      message.success(`成功${jsonImportMode === 'replace' ? '替换' : '追加'} ${list.length} 个出站`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'JSON 解析失败');
    }
  };

  const handleImportSelectedNodeLinks = () => {
    const items = importClientLinks?.linkItems || [];
    const chosen = items.filter((_, idx) => selectedLinkKeys.includes(String(idx)));
    if (chosen.length === 0) {
      message.warning('请至少勾选一条面板节点入站链接');
      return;
    }
    const failures: string[] = [];
    const built: XrayOutbound[] = [];
    for (const item of chosen) {
      try {
        const preferredTag = `${item.inboundRemark || item.protocol}-${item.nodeName}`;
        built.push(parseShareLinkToOutbound(item.link, preferredTag));
      } catch (err) {
        failures.push(`${item.inboundRemark || item.protocol}/${item.nodeName}: ${err instanceof Error ? err.message : '失败'}`);
      }
    }
    if (built.length > 0) {
      mutateTemplate((draft) => {
        const used = new Set(draft.outbounds.map((o) => o.tag));
        for (const ob of built) {
          ob.tag = makeUniqueTag(ob.tag, used);
          used.add(ob.tag);
          draft.outbounds.push(ob);
        }
      });
    }
    setNodeImportOpen(false);
    setSelectedLinkKeys([]);
    if (failures.length > 0) {
      message.warning(`导入 ${built.length} 个，跳过 ${failures.length} 个（${failures[0]}）`, 6);
    } else {
      message.success(`已将 ${built.length} 个面板入站导入为当前节点出站`);
    }
  };

  const outboundColumns: ColumnsType<XrayOutbound & { __idx: number }> = [
    {
      title: '顺序',
      width: 168,
      render: (_, row) => (
        <div className="mcui-outbound-order">
          <Text type="secondary" className="mcui-outbound-order-idx">
            #{row.__idx + 1}
          </Text>
          <span className="mcui-outbound-order-default">
            {row.__idx === 0 ? (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                默认
              </Tag>
            ) : (
              <Tooltip title="设为默认出站（移至第一位）">
                <Button
                  type="text"
                  size="small"
                  icon={<StarOutlined />}
                  onClick={() => {
                    mutateTemplate((draft) => {
                      setDefaultOutboundTag(draft, row.tag);
                    });
                  }}
                />
              </Tooltip>
            )}
          </span>
          <Button
            type="text"
            size="small"
            icon={<ArrowUpOutlined />}
            disabled={row.__idx === 0}
            onClick={() =>
              mutateTemplate((draft) => {
                const [moved] = draft.outbounds.splice(row.__idx, 1);
                draft.outbounds.splice(row.__idx - 1, 0, moved);
              })
            }
          />
          <Button
            type="text"
            size="small"
            icon={<ArrowDownOutlined />}
            disabled={row.__idx === outbounds.length - 1}
            onClick={() =>
              mutateTemplate((draft) => {
                const [moved] = draft.outbounds.splice(row.__idx, 1);
                draft.outbounds.splice(row.__idx + 1, 0, moved);
              })
            }
          />
        </div>
      ),
    },
    {
      title: 'Tag 标识',
      width: 190,
      render: (_, row) => {
        const dialer = (row.streamSettings as Record<string, any> | undefined)?.sockopt?.dialerProxy;
        return (
          <Space orientation="vertical" size={2}>
            <Space size={4} wrap>
              <Text strong className="mono">
                {row.tag}
              </Text>
              {isBalancerLoopbackTag(row.tag) && <Tag color="purple">均衡回环</Tag>}
            </Space>
            {dialer && (
              <Tag color="geekblue" style={{ width: 'fit-content' }}>
                via {dialer}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: '协议',
      width: 115,
      render: (_, row) => {
        const proto = (row.protocol || '').toLowerCase();
        return <Tag color={PROTOCOL_COLOR[proto] || 'default'}>{proto || '-'}</Tag>;
      },
    },
    {
      title: '参数与链路摘要',
      ellipsis: { showTitle: false },
      render: (_, row) => {
        const summary = summarizeOutbound(row);
        return (
          <Tooltip title={summary}>
            <Text className="mono mcui-ellipsis" style={{ fontSize: 12 }}>
              {summary}
            </Text>
          </Tooltip>
        );
      },
    },
    {
      title: '连通性 / 延迟',
      width: 120,
      render: (_, row) => {
        const isProbing = probingTags.includes(row.tag);
        const res = probeResults[row.tag];
        if (isProbing) return <Tag color="processing">测速中...</Tag>;
        if (!res) return <Text type="secondary">-</Text>;
        const color = !res.ok ? 'error' : res.latencyMs <= 150 ? 'success' : res.latencyMs <= 400 ? 'warning' : 'volcano';
        const tip = res.ok
          ? `${res.mode.toUpperCase()} · ${res.target || ''}${res.statusCode ? ` (HTTP ${res.statusCode})` : ''}`
          : res.error || '连接失败';
        return (
          <Tooltip title={tip}>
            <Tag color={color} style={{ marginInlineEnd: 0 }}>
              {res.ok ? `${res.latencyMs} ms` : '失败'}
            </Tag>
          </Tooltip>
        );
      },
    },
    {
      title: '操作',
      width: 185,
      align: 'right',
      render: (_, row) => (
        <div className="mcui-table-actions">
          <Tooltip title={`测试出站连通性 (${probeMode.toUpperCase()})`}>
            <Button
              type="link"
              size="small"
              icon={<ThunderboltOutlined />}
              loading={probingTags.includes(row.tag)}
              disabled={!selectedNode?.online}
              onClick={() => void probeOutbounds([row.tag])}
            />
          </Tooltip>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setEditingObIdx(row.__idx);
              setOutboundModalMode('edit');
              setOutboundModalOpen(true);
            }}
          >
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            onClick={() =>
              mutateTemplate((draft) => {
                const clone = JSON.parse(JSON.stringify(row)) as XrayOutbound & { __idx?: number };
                delete clone.__idx;
                clone.tag = makeUniqueTag(`${clone.tag}-copy`, draft.outbounds.map((o) => o.tag));
                draft.outbounds.splice(row.__idx + 1, 0, clone);
              })
            }
          >
            复制
          </Button>
          <Popconfirm
            title={`确认删除出站 "${row.tag}"？`}
            description={outboundReferences(row.tag).length ? `请先处理引用：${outboundReferences(row.tag).join('、')}` : row.__idx === 0 ? `默认出站将变为 ${outbounds[1]?.tag || '无'}` : undefined}
            okButtonProps={{ disabled: outboundReferences(row.tag).length > 0 }}
            onConfirm={() => {
              mutateTemplate((draft) => {
                draft.outbounds.splice(row.__idx, 1);
              });
            }}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </div>
      ),
    },
  ];

  const outboundRows = useMemo(
    () => outbounds.map((o, idx) => ({ ...o, __idx: idx })),
    [outbounds],
  );

  const linkItems: ShareLinkItem[] = importClientLinks?.linkItems || [];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mcui-page-header">
        <div className="mcui-page-header-meta">
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            Xray 路由与出站编排 (3x-ui 模板)
          </Typography.Title>
          <Text type="secondary" style={{ fontSize: 13 }}>
            支持分享链接秒转配置、多跳链式代理 (dialerProxy)、RoutingBasic 分流、均衡器测速与内置 DNS
          </Text>
        </div>

        <div className="mcui-filter-bar">
          {selectors}

          <Segmented
            value={viewMode}
            onChange={(val) => handleViewModeChange(val as 'visual' | 'json')}
            options={[
              { label: '可视化编排', value: 'visual', icon: <BranchesOutlined /> },
              { label: '高级 JSON', value: 'json', icon: <CodeOutlined /> },
            ]}
          />

          <Tooltip title="从服务端重新加载">
            <Button
              icon={<ReloadOutlined />}
              onClick={() => {
                if (!dirty) {
                  void refetchConfig();
                  return;
                }
                Modal.confirm({
                  title: '确认重新加载配置？',
                  content: '当前存在未保存的修改，重新加载将丢弃这些修改。',
                  okText: '放弃修改并重载',
                  cancelText: '取消',
                  okButtonProps: { danger: true },
                  onOk: () => void refetchConfig(),
                });
              }}
              disabled={!selectedNodeId}
            />
          </Tooltip>

          <Popconfirm
            title="确认恢复为 MCUI 默认出站与路由配置（将清空自定义 DNS/均衡器/规则）？"
            onConfirm={() => resetMutation.mutate()}
            disabled={!selectedNodeId || configData?.isDefault}
          >
            <Button disabled={!selectedNodeId || configData?.isDefault} loading={resetMutation.isPending}>
              恢复默认
            </Button>
          </Popconfirm>

          <Button
            type="primary"
            icon={<SaveOutlined />}
            disabled={!selectedNodeId}
            loading={saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            {dirty ? '保存并下发 *' : '保存并下发'}
          </Button>
        </div>
      </div>

        <Spin spinning={configLoading}>
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            {dirty && (
              <div className="mcui-dirty-banner">
                <Text strong style={{ fontSize: 13 }}>
                  当前有未保存的 Xray 路由 / 出站修改，请记得保存并下发至节点
                </Text>
                <Space size={8}>
                  <Button
                    size="small"
                    onClick={() => {
                      if (!configData) return;
                      const next = templateFromConfig(configData);
                      setTemplate(next);
                      setAdvancedJsonText(serializeSection(next, jsonSection));
                      setDirty(false);
                    }}
                  >
                    放弃修改
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<SaveOutlined />}
                    loading={saveMutation.isPending}
                    onClick={() => saveMutation.mutate()}
                  >
                    立即保存并下发
                  </Button>
                </Space>
              </div>
            )}
            {selectedNode && (!selectedNode.online || !selectedNodeXraySlot?.installed) && (
              <Alert
                type="warning"
                showIcon
                title={
                  !selectedNodeXraySlot?.installed
                    ? `节点 "${selectedNode.name}" 尚未安装 Xray 内核，配置将保存在主控，待安装启动 Xray 后自动下发。`
                    : `节点 "${selectedNode.name}" 当前离线，保存的配置将在节点恢复在线后自动同步。`
                }
              />
            )}

            {configData?.syncStatus === 'pending' && (
              <Alert
                type="warning"
                showIcon
                title="最近一次下发存在待同步异常"
                description={configData.syncErrors?.join('；')}
              />
            )}

            {configData?.isDefault && (
              <Alert
                type="info"
                showIcon
                title="当前节点使用系统默认出站路由模板（direct 直连 + blocked 拦截私有 IP）。任意修改并保存后将持久化至该节点。"
              />
            )}

            {viewMode === 'visual' ? (
              <Card className="mcui-card">
                <Tabs
                  activeKey={activeTab}
                  onChange={(k) => setActiveTab(k as typeof activeTab)}
                  items={[
                    {
                      key: 'outbounds',
                      label: `出站管理 (${outbounds.length})`,
                      children: (
                        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                          <Space wrap>
                            <Button
                              type="primary"
                              icon={<PlusOutlined />}
                              onClick={() => {
                                setEditingObIdx(null);
                                setOutboundModalMode('add');
                                setOutboundModalOpen(true);
                              }}
                            >
                              添加出站 (支持分享链接转 JSON)
                            </Button>
                            <Button
                              icon={<LinkOutlined />}
                              onClick={() => {
                                setBatchLinkText('');
                                setBatchDefaultDialer(undefined);
                                setBatchLinkOpen(true);
                              }}
                            >
                              批量链接 / 订阅导入
                            </Button>
                            <Space.Compact>
                              <Select
                                value={probeMode}
                                onChange={(v) => setProbeMode(v as 'tcp' | 'http')}
                                style={{ width: 88 }}
                                options={[
                                  { value: 'tcp', label: 'TCP' },
                                  { value: 'http', label: 'HTTP' },
                                ]}
                              />
                              <Button
                                icon={<ThunderboltOutlined />}
                                loading={probingTags.length > 0}
                                disabled={!selectedNode?.online || outbounds.length === 0}
                                onClick={() => void probeOutbounds()}
                              >
                                全部测速
                              </Button>
                            </Space.Compact>
                            <Button
                              icon={<CloudDownloadOutlined />}
                              onClick={() => {
                                setSelectedLinkKeys([]);
                                setNodeImportOpen(true);
                              }}
                            >
                              从面板其他节点导入
                            </Button>
                            <Button
                              icon={<ImportOutlined />}
                              onClick={() => {
                                setJsonImportText('');
                                setJsonImportOpen(true);
                              }}
                            >
                              导入出站 JSON
                            </Button>
                            <Button
                              icon={<CopyOutlined />}
                              onClick={() =>
                                copyToClipboard(JSON.stringify(outbounds, null, 2)).then(() =>
                                  message.success('已复制全部 Outbounds JSON'),
                                )
                              }
                            >
                              复制出站 JSON
                            </Button>
                          </Space>

                          <Table
                            rowKey="__idx"
                            size="small"
                            scroll={{ x: 910 }}
                            columns={outboundColumns}
                            dataSource={outboundRows}
                            pagination={false}
                            locale={{ emptyText: <Empty description="暂无出站节点，请添加或导入" /> }}
                          />
                        </Space>
                      ),
                    },
                    {
                      key: 'routing',
                      label: `路由与基础分流 (${rules.length})`,
                      children: (
                        <RoutingSection
                          template={template}
                          mutateTemplate={mutateTemplate}
                          inboundTagOptions={inboundTagOptions}
                          clientEmailOptions={clientEmailOptions}
                        />
                      ),
                    },
                    {
                      key: 'balancers',
                      label: `负载均衡与测速 (${balancers.length})`,
                      children: (
                        <BalancersSection template={template} mutateTemplate={mutateTemplate} />
                      ),
                    },
                    {
                      key: 'dns',
                      label: `DNS 与 FakeDNS${template.dns ? ' (已启用)' : ''}`,
                      children: <DnsSection template={template} mutateTemplate={mutateTemplate} />,
                    },
                  ]}
                />
              </Card>
            ) : (
              <Card className="mcui-card">
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                  <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
                    <Space wrap>
                      <Text strong>编辑区块：</Text>
                      <Select<JsonSectionKey>
                        value={jsonSection}
                        style={{ width: 240 }}
                        options={JSON_SECTION_OPTIONS}
                        onChange={handleJsonSectionChange}
                      />
                    </Space>
                    <Space wrap>
                      <Button
                        size="small"
                        onClick={() => {
                          try {
                            const parsed = JSON.parse(advancedJsonText);
                            setAdvancedJsonText(JSON.stringify(parsed, null, 2));
                          } catch {
                            message.error('JSON 语法无效，无法格式化');
                          }
                        }}
                      >
                        格式化 JSON
                      </Button>
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() =>
                          copyToClipboard(advancedJsonText).then(() =>
                            message.success('已复制当前 JSON'),
                          )
                        }
                      >
                        复制当前区块
                      </Button>
                    </Space>
                  </Space>

                  <Alert
                    type="info"
                    showIcon
                    title="提示：下发到节点 Agent 时，mcui 会自动保留并前置 mcui-api 控制面出站及规则，并将已禁用的路由规则过滤。"
                  />

                  <Input.TextArea
                    className="mono"
                    rows={22}
                    value={advancedJsonText}
                    onChange={(e) => {
                      setAdvancedJsonText(e.target.value);
                      setDirty(true);
                    }}
                    style={{ fontSize: 12 }}
                  />
                </Space>
              </Card>
            )}
          </Space>
        </Spin>

      {/* Outbound Add/Edit Modal (with Share Link -> JSON/Form Parser inside!) */}
      <OutboundModal
        open={outboundModalOpen}
        mode={outboundModalMode}
        initialOutbound={editingObIdx !== null ? outbounds[editingObIdx] : null}
        existingTags={existingOutboundTags}
        onCancel={() => setOutboundModalOpen(false)}
        onSave={handleSaveOutbound}
      />

      {/* Batch Share Link Import Modal */}
      <Modal
        open={batchLinkOpen}
        title="批量分享链接 / Base64 订阅导入"
        width={680}
        onCancel={() => setBatchLinkOpen(false)}
        onOk={handleBatchShareImport}
        okText="批量解析并导入"
        cancelText="取消"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            title="支持一行一个节点链接（vless:// / vmess:// / trojan:// / ss:// / hy2:// / wireguard:// / socks:// / http://），或直接粘贴整段 Base64 订阅内容。"
          />
          <div>
            <Text>可选：统一绑定前置代理链 (dialerProxy)</Text>
            <Select
              allowClear
              style={{ width: '100%', marginTop: 4 }}
              value={batchDefaultDialer}
              onChange={(v) => setBatchDefaultDialer(v)}
              placeholder="留空则直接连接各节点"
              options={existingOutboundTags
                .filter((t) => t && t !== 'mcui-api' && !isBalancerLoopbackTag(t))
                .map((t) => ({ value: t, label: t }))}
            />
          </div>
          <Input.TextArea
            className="mono"
            rows={10}
            value={batchLinkText}
            onChange={(e) => setBatchLinkText(e.target.value)}
            placeholder="粘贴多行分享链接或 Base64 订阅文本..."
            style={{ fontSize: 12 }}
          />
        </Space>
      </Modal>

      {/* Outbound JSON Import Modal */}
      <Modal
        open={jsonImportOpen}
        title="导入 Outbounds JSON"
        width={640}
        onCancel={() => setJsonImportOpen(false)}
        onOk={handleOutboundJsonImport}
        okText="执行导入"
        cancelText="取消"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Radio.Group
            value={jsonImportMode}
            onChange={(e) => setJsonImportMode(e.target.value)}
            optionType="button"
          >
            <Radio.Button value="append">追加到现有出站</Radio.Button>
            <Radio.Button value="replace">替换全部出站列表</Radio.Button>
          </Radio.Group>
          <Input.TextArea
            className="mono"
            rows={12}
            value={jsonImportText}
            onChange={(e) => setJsonImportText(e.target.value)}
            placeholder='粘贴单个出站 JSON 对象 { "tag": "...", "protocol": "..." } 或对象数组'
            style={{ fontSize: 12 }}
          />
        </Space>
      </Modal>

      {/* Panel Node Inbound -> Chained Outbound Import Modal */}
      <Modal
        open={nodeImportOpen}
        title="从面板现有节点导入链式出站"
        width={700}
        onCancel={() => setNodeImportOpen(false)}
        onOk={handleImportSelectedNodeLinks}
        okText="导入选中入站为出站"
        cancelText="取消"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            title="选择任意客户端以读取其在面板纳管节点上的连接凭据，并一键转换为当前节点的上游代理出站（支持跨机中转 / 链式落地）。"
          />
          <Select
            style={{ width: '100%' }}
            placeholder="选择一个客户端获取连接凭据"
            value={selectedImportClientId}
            onChange={(v) => {
              setSelectedImportClientId(v);
              setSelectedLinkKeys([]);
            }}
            options={clients.map((c) => ({
              value: c.id,
              label: `${c.email}${c.subId ? ` (${c.subId})` : ''}`,
            }))}
          />

          <Spin spinning={importLinksLoading}>
            {selectedImportClientId ? (
              linkItems.length === 0 ? (
                <Empty description="该客户端暂无可用入站链接" />
              ) : (
                <Checkbox.Group
                  style={{ width: '100%' }}
                  value={selectedLinkKeys}
                  onChange={(vals) => setSelectedLinkKeys(vals.map(String))}
                >
                  <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                    {linkItems.map((item, idx) => (
                      <div
                        key={`${item.nodeId}-${item.inboundId}-${idx}`}
                        className="mcui-sub-card"
                      >
                        <Checkbox value={String(idx)}>
                          <Space size={8} wrap>
                            <Text strong>{item.inboundRemark || `入站:${item.port}`}</Text>
                            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                              {item.nodeName}
                            </Tag>
                            <Tag style={{ marginInlineEnd: 0 }}>{item.protocol}</Tag>
                            <Text type="secondary" className="mono" style={{ fontSize: 12 }}>
                              :{item.port}
                            </Text>
                          </Space>
                        </Checkbox>
                      </div>
                    ))}
                  </Space>
                </Checkbox.Group>
              )
            ) : (
              <Empty description="请先选择客户端" />
            )}
          </Spin>
        </Space>
      </Modal>
    </Space>
  );
}
