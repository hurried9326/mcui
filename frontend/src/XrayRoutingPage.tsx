import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Dropdown,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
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
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  apiRequest,
  type ClientItem,
  type ConfigSyncResult,
  type InboundItem,
  type NodeItem,
  type NodeXrayConfigView,
  type SubscriptionBundle,
  type XrayOutbound,
  type XrayRoutingBalancer,
  type XrayRoutingConfig,
  type XrayRoutingRule,
} from './api';
import {
  FREEDOM_DOMAIN_STRATEGIES,
  OUTBOUND_PROTOCOL_OPTIONS,
  ROUTING_RULE_PRESETS,
  STRUCTURED_OUTBOUND_PROTOCOLS,
  buildOutboundFromForm,
  extractOutboundFormValues,
  parseShareLinkToOutbound,
  summarizeOutbound,
  summarizeRoutingRule,
  type OutboundFormValues,
} from './xrayOutboundHelpers';

interface RuleFormValues {
  targetType: 'outbound' | 'balancer';
  outboundTag?: string;
  balancerTag?: string;
  ruleTag?: string;
  inboundTag?: string[];
  domain?: string[];
  ip?: string[];
  port?: string;
  sourcePort?: string;
  network?: string;
  protocol?: string[];
  source?: string[];
  user?: string[];
  rawRuleJson?: string;
}

interface BalancerFormValues {
  tag: string;
  selector: string[];
  strategyType: string;
}

interface NodeRoutingOption {
  value: number;
  label: string;
  searchText: string;
  online: boolean;
  xrayInstalled: boolean;
  xrayVersion: string;
}

function showXraySyncResult(result: ConfigSyncResult, okMsg: string, pendingPrefix: string) {
  if (result.syncStatus === 'pending') {
    const details = result.syncErrors?.join('；');
    message.warning(`${pendingPrefix}${details ? `：${details}` : ''}`, 8);
    return;
  }
  message.success(okMsg);
}

function moveItem<T>(arr: T[], idx: number, delta: -1 | 1): T[] {
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= arr.length) return arr;
  const copy = [...arr];
  const [item] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, item);
  return copy;
}

function uniqueTag(base: string, existingTags: Set<string>): string {
  const clean = base.trim() && base.trim() !== 'mcui-api' ? base.trim() : 'outbound';
  if (!existingTags.has(clean)) return clean;
  let i = 2;
  while (existingTags.has(`${clean}-${i}`)) i++;
  return `${clean}-${i}`;
}

export default function XrayRoutingPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');
  const [activeTab, setActiveTab] = useState<'outbounds' | 'routing'>('outbounds');
  const [outbounds, setOutbounds] = useState<XrayOutbound[]>([]);
  const [routing, setRouting] = useState<XrayRoutingConfig>({ domainStrategy: 'AsIs', rules: [] });
  const [rawOutboundsJson, setRawOutboundsJson] = useState('[]');
  const [rawRoutingJson, setRawRoutingJson] = useState('{}');
  const [dirty, setDirty] = useState(false);

  // Outbound modal state
  const [obModalOpen, setObModalOpen] = useState(false);
  const [editingObIdx, setEditingObIdx] = useState<number | null>(null);
  const [obModalMode, setObModalMode] = useState<'form' | 'json'>('form');
  const [obForm] = Form.useForm<OutboundFormValues>();
  const watchedObProto = Form.useWatch('protocol', obForm) || 'freedom';
  const watchedObNet = Form.useWatch('network', obForm) || 'tcp';
  const watchedObSec = Form.useWatch('security', obForm) || 'none';
  const watchedFreedomFrag = Form.useWatch('freedomFragmentEnabled', obForm);
  const watchedMuxEnabled = Form.useWatch('muxEnabled', obForm);

  // Import modals
  const [linkImportOpen, setLinkImportOpen] = useState(false);
  const [shareLinkInput, setShareLinkInput] = useState('');
  const [shareLinkTag, setShareLinkTag] = useState('');
  const [nodeImportOpen, setNodeImportOpen] = useState(false);
  const [selectedImportClientId, setSelectedImportClientId] = useState<number | undefined>(undefined);

  // Rule modal state
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [ruleModalMode, setRuleModalMode] = useState<'form' | 'json'>('form');
  const [ruleForm] = Form.useForm<RuleFormValues>();
  const watchedRuleTargetType = Form.useWatch('targetType', ruleForm) || 'outbound';

  // Balancer modal state
  const [balancerModalOpen, setBalancerModalOpen] = useState(false);
  const [editingBalancerIdx, setEditingBalancerIdx] = useState<number | null>(null);
  const [balancerForm] = Form.useForm<BalancerFormValues>();

  const { data: nodes = [], isLoading: nodesLoading } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => apiRequest<NodeItem[]>('/api/nodes'),
  });

  const { data: inbounds = [] } = useQuery({
    queryKey: ['inbounds'],
    queryFn: () => apiRequest<InboundItem[]>('/api/inbounds'),
  });

  const { data: clients = [] } = useQuery({
    queryKey: ['clients'],
    queryFn: () => apiRequest<ClientItem[]>('/api/clients'),
  });

  const requestedNodeId = useMemo(() => {
    const raw = Number(searchParams.get('node') || '0');
    return Number.isInteger(raw) && raw > 0 ? raw : 0;
  }, [searchParams]);

  const selectedNodeId = useMemo(() => {
    if (requestedNodeId > 0 && nodes.some((n) => n.id === requestedNodeId)) {
      return requestedNodeId;
    }
    const xrayNode = nodes.find((n) => n.cores?.some((c) => c.coreType === 'xray' && c.installed));
    return xrayNode?.id ?? nodes[0]?.id ?? 0;
  }, [nodes, requestedNodeId]);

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
    const ob = Array.isArray(configData.outbounds) ? configData.outbounds : [];
    const rt: XrayRoutingConfig = configData.routing && typeof configData.routing === 'object'
      ? configData.routing
      : { domainStrategy: 'AsIs', rules: [] };
    setOutbounds(ob);
    setRouting({
      ...rt,
      domainStrategy: rt.domainStrategy || 'AsIs',
      rules: Array.isArray(rt.rules) ? rt.rules : [],
    });
    setRawOutboundsJson(JSON.stringify(ob, null, 2));
    setRawRoutingJson(JSON.stringify(rt, null, 2));
    setDirty(false);
  }, [configData]);

  const updateLocalOutbounds = (next: XrayOutbound[]) => {
    setOutbounds(next);
    setRawOutboundsJson(JSON.stringify(next, null, 2));
    setDirty(true);
  };

  const updateLocalRouting = (next: XrayRoutingConfig) => {
    setRouting(next);
    setRawRoutingJson(JSON.stringify(next, null, 2));
    setDirty(true);
  };

  const handleSelectNode = (nodeId: number) => {
    const next = new URLSearchParams(searchParams);
    if (nodeId > 0) next.set('node', String(nodeId));
    else next.delete('node');
    setSearchParams(next);
  };

  const handleViewModeChange = (nextMode: 'visual' | 'json') => {
    if (nextMode === viewMode) return;
    if (nextMode === 'json') {
      setRawOutboundsJson(JSON.stringify(outbounds, null, 2));
      setRawRoutingJson(JSON.stringify(routing, null, 2));
      setViewMode('json');
      return;
    }
    try {
      const parsedOb = JSON.parse(rawOutboundsJson);
      const parsedRt = JSON.parse(rawRoutingJson);
      if (!Array.isArray(parsedOb)) {
        throw new Error('Outbounds 必须是 JSON 数组');
      }
      if (!parsedRt || typeof parsedRt !== 'object' || Array.isArray(parsedRt)) {
        throw new Error('Routing 必须是 JSON 对象');
      }
      setOutbounds(parsedOb);
      setRouting({
        ...parsedRt,
        domainStrategy: parsedRt.domainStrategy || 'AsIs',
        rules: Array.isArray(parsedRt.rules) ? parsedRt.rules : [],
      });
      setViewMode('visual');
    } catch (e) {
      message.error(e instanceof Error ? e.message : 'JSON 语法无效，请先修正');
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      let payloadOb = outbounds;
      let payloadRt = routing;
      if (viewMode === 'json') {
        try {
          payloadOb = JSON.parse(rawOutboundsJson);
          payloadRt = JSON.parse(rawRoutingJson);
        } catch {
          throw new Error('Outbounds 或 Routing JSON 语法无效');
        }
      }
      return apiRequest<NodeXrayConfigView>(`/api/nodes/${selectedNodeId}/xray-config`, {
        method: 'PUT',
        body: JSON.stringify({ outbounds: payloadOb, routing: payloadRt }),
      });
    },
    onSuccess: (res) => {
      qc.setQueryData(['node-xray-config', selectedNodeId], res);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      setDirty(false);
      showXraySyncResult(
        res,
        'Xray 出站与路由配置已保存并下发至节点',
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
        '已恢复内置默认配置并同步至节点',
        '已恢复默认配置，但节点暂未生效',
      );
    },
    onError: (e: Error) => message.error(e.message),
  });

  // --- Outbound modal handlers ---
  const openCreateOutbound = (preset?: XrayOutbound) => {
    setEditingObIdx(null);
    const existingTags = new Set(outbounds.map((o) => o.tag));
    const seed: XrayOutbound = preset
      ? { ...preset, tag: uniqueTag(preset.tag, existingTags) }
      : { tag: uniqueTag('outbound', existingTags), protocol: 'freedom', settings: {} };
    obForm.resetFields();
    obForm.setFieldsValue(extractOutboundFormValues(seed));
    setObModalMode(STRUCTURED_OUTBOUND_PROTOCOLS.has(seed.protocol.toLowerCase()) ? 'form' : 'json');
    setObModalOpen(true);
  };

  const openEditOutbound = (idx: number) => {
    const target = outbounds[idx];
    if (!target) return;
    setEditingObIdx(idx);
    obForm.resetFields();
    obForm.setFieldsValue(extractOutboundFormValues(target));
    setObModalMode(STRUCTURED_OUTBOUND_PROTOCOLS.has((target.protocol || '').toLowerCase()) ? 'form' : 'json');
    setObModalOpen(true);
  };

  const handleObModalModeChange = (nextMode: 'form' | 'json') => {
    if (nextMode === obModalMode) return;
    if (nextMode === 'json') {
      const existing = editingObIdx !== null ? outbounds[editingObIdx] : null;
      const built = buildOutboundFromForm(obForm.getFieldsValue(), existing);
      obForm.setFieldsValue({ rawOutboundJson: JSON.stringify(built, null, 2) });
      setObModalMode('json');
      return;
    }
    try {
      const parsed = JSON.parse(obForm.getFieldValue('rawOutboundJson') || '{}') as XrayOutbound;
      obForm.setFieldsValue(extractOutboundFormValues(parsed));
      setObModalMode('form');
    } catch {
      message.error('当前出站 JSON 语法无效，无法切回可视化表单');
    }
  };

  const handleSaveOutboundModal = (vals: OutboundFormValues) => {
    let nextOb: XrayOutbound;
    if (obModalMode === 'json') {
      try {
        nextOb = JSON.parse(vals.rawOutboundJson || '{}') as XrayOutbound;
      } catch {
        message.error('出站 JSON 语法无效');
        return;
      }
    } else {
      const existing = editingObIdx !== null ? outbounds[editingObIdx] : null;
      nextOb = buildOutboundFromForm(vals, existing);
    }

    const tag = (nextOb.tag || '').trim();
    if (!tag) {
      message.error('出站 Tag 不能为空');
      return;
    }
    if (tag === 'mcui-api') {
      message.error('mcui-api 为系统保留标签，请更换其他 Tag');
      return;
    }
    if (!nextOb.protocol?.trim()) {
      message.error('请选择出站协议');
      return;
    }
    const dupIdx = outbounds.findIndex((o, i) => i !== editingObIdx && o.tag === tag);
    if (dupIdx !== -1) {
      message.error(`Tag "${tag}" 已存在，请使用唯一标签`);
      return;
    }
    nextOb.tag = tag;

    const oldTag = editingObIdx !== null ? outbounds[editingObIdx]?.tag : undefined;
    let nextList = [...outbounds];
    if (editingObIdx !== null) {
      nextList[editingObIdx] = nextOb;
    } else {
      nextList.push(nextOb);
    }

    // Keep rule outboundTag / dialerProxy references updated on tag rename
    if (oldTag && oldTag !== tag) {
      nextList = nextList.map((o) => {
        if (o.streamSettings?.sockopt?.dialerProxy === oldTag) {
          return {
            ...o,
            streamSettings: {
              ...o.streamSettings,
              sockopt: { ...o.streamSettings.sockopt, dialerProxy: tag },
            },
          };
        }
        return o;
      });
      const updatedRules = (routing.rules || []).map((r) =>
        r.outboundTag === oldTag ? { ...r, outboundTag: tag } : r,
      );
      updateLocalRouting({ ...routing, rules: updatedRules });
    }
    updateLocalOutbounds(nextList);
    setObModalOpen(false);
  };

  const handleImportShareLink = () => {
    try {
      const imported = parseShareLinkToOutbound(shareLinkInput, shareLinkTag);
      setLinkImportOpen(false);
      setShareLinkInput('');
      setShareLinkTag('');
      openCreateOutbound(imported);
      message.success(`已解析 ${imported.protocol.toUpperCase()} 出站，请确认参数后保存`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '解析分享链接失败');
    }
  };

  // --- Rule modal handlers ---
  const openCreateRule = (preset?: XrayRoutingRule) => {
    setEditingRuleIdx(null);
    ruleForm.resetFields();
    const defaultOb = preset?.outboundTag && outbounds.some((o) => o.tag === preset.outboundTag)
      ? preset.outboundTag
      : outbounds[0]?.tag;
    const seed: XrayRoutingRule = preset
      ? { ...preset, outboundTag: defaultOb }
      : { type: 'field', outboundTag: defaultOb };
    ruleForm.setFieldsValue({
      targetType: seed.balancerTag ? 'balancer' : 'outbound',
      outboundTag: seed.outboundTag || defaultOb,
      balancerTag: seed.balancerTag,
      ruleTag: seed.ruleTag || '',
      inboundTag: seed.inboundTag || [],
      domain: seed.domain || [],
      ip: seed.ip || [],
      port: seed.port || '',
      sourcePort: seed.sourcePort || '',
      network: seed.network || undefined,
      protocol: seed.protocol || [],
      source: seed.source || [],
      user: seed.user || [],
      rawRuleJson: JSON.stringify(seed, null, 2),
    });
    setRuleModalMode('form');
    setRuleModalOpen(true);
  };

  const openEditRule = (idx: number) => {
    const r = (routing.rules || [])[idx];
    if (!r) return;
    setEditingRuleIdx(idx);
    ruleForm.resetFields();
    ruleForm.setFieldsValue({
      targetType: r.balancerTag ? 'balancer' : 'outbound',
      outboundTag: r.outboundTag,
      balancerTag: r.balancerTag,
      ruleTag: r.ruleTag || '',
      inboundTag: r.inboundTag || [],
      domain: r.domain || [],
      ip: r.ip || [],
      port: r.port || '',
      sourcePort: r.sourcePort || '',
      network: r.network || undefined,
      protocol: r.protocol || [],
      source: r.source || [],
      user: r.user || [],
      rawRuleJson: JSON.stringify(r, null, 2),
    });
    setRuleModalMode(r.attrs && Object.keys(r.attrs).length > 0 ? 'json' : 'form');
    setRuleModalOpen(true);
  };

  const buildRuleFromForm = (vals: RuleFormValues, existing?: XrayRoutingRule): XrayRoutingRule => {
    const next: XrayRoutingRule = {
      ...(existing || {}),
      type: 'field',
    };
    delete next.outboundTag;
    delete next.balancerTag;
    delete next.ruleTag;
    delete next.inboundTag;
    delete next.domain;
    delete next.ip;
    delete next.port;
    delete next.sourcePort;
    delete next.network;
    delete next.protocol;
    delete next.source;
    delete next.user;

    if (vals.targetType === 'balancer' && vals.balancerTag) {
      next.balancerTag = vals.balancerTag;
    } else if (vals.outboundTag) {
      next.outboundTag = vals.outboundTag;
    }
    if (vals.ruleTag?.trim()) next.ruleTag = vals.ruleTag.trim();
    if (vals.inboundTag?.length) next.inboundTag = vals.inboundTag;
    if (vals.domain?.length) next.domain = vals.domain;
    if (vals.ip?.length) next.ip = vals.ip;
    if (vals.port?.trim()) next.port = vals.port.trim();
    if (vals.sourcePort?.trim()) next.sourcePort = vals.sourcePort.trim();
    if (vals.network?.trim()) next.network = vals.network.trim();
    if (vals.protocol?.length) next.protocol = vals.protocol;
    if (vals.source?.length) next.source = vals.source;
    if (vals.user?.length) next.user = vals.user;
    return next;
  };

  const handleRuleModalModeChange = (nextMode: 'form' | 'json') => {
    if (nextMode === ruleModalMode) return;
    if (nextMode === 'json') {
      const existing = editingRuleIdx !== null ? (routing.rules || [])[editingRuleIdx] : undefined;
      const built = buildRuleFromForm(ruleForm.getFieldsValue(), existing);
      ruleForm.setFieldsValue({ rawRuleJson: JSON.stringify(built, null, 2) });
      setRuleModalMode('json');
      return;
    }
    try {
      const parsed = JSON.parse(ruleForm.getFieldValue('rawRuleJson') || '{}') as XrayRoutingRule;
      ruleForm.setFieldsValue({
        targetType: parsed.balancerTag ? 'balancer' : 'outbound',
        outboundTag: parsed.outboundTag,
        balancerTag: parsed.balancerTag,
        ruleTag: parsed.ruleTag || '',
        inboundTag: parsed.inboundTag || [],
        domain: parsed.domain || [],
        ip: parsed.ip || [],
        port: parsed.port || '',
        sourcePort: parsed.sourcePort || '',
        network: parsed.network || undefined,
        protocol: parsed.protocol || [],
        source: parsed.source || [],
        user: parsed.user || [],
      });
      setRuleModalMode('form');
    } catch {
      message.error('当前规则 JSON 语法无效');
    }
  };

  const handleSaveRuleModal = (vals: RuleFormValues) => {
    let nextRule: XrayRoutingRule;
    if (ruleModalMode === 'json') {
      try {
        nextRule = JSON.parse(vals.rawRuleJson || '{}') as XrayRoutingRule;
      } catch {
        message.error('规则 JSON 语法无效');
        return;
      }
    } else {
      const existing = editingRuleIdx !== null ? (routing.rules || [])[editingRuleIdx] : undefined;
      nextRule = buildRuleFromForm(vals, existing);
    }

    if (!nextRule.outboundTag && !nextRule.balancerTag) {
      message.error('请选择目标出站或负载均衡器');
      return;
    }
    const hasCondition = Boolean(
      nextRule.inboundTag?.length ||
        nextRule.domain?.length ||
        nextRule.ip?.length ||
        nextRule.port ||
        nextRule.sourcePort ||
        nextRule.network ||
        nextRule.protocol?.length ||
        nextRule.source?.length ||
        nextRule.user?.length ||
        (nextRule.attrs && Object.keys(nextRule.attrs).length > 0),
    );
    if (!hasCondition) {
      message.error('路由规则至少需要填写一个匹配条件（例如域名、IP、端口、入站或协议）');
      return;
    }

    const nextRules = [...(routing.rules || [])];
    if (editingRuleIdx !== null) {
      nextRules[editingRuleIdx] = nextRule;
    } else {
      nextRules.push(nextRule);
    }
    updateLocalRouting({ ...routing, rules: nextRules });
    setRuleModalOpen(false);
  };

  // --- Balancer handlers ---
  const openCreateBalancer = () => {
    setEditingBalancerIdx(null);
    balancerForm.resetFields();
    balancerForm.setFieldsValue({ tag: '', selector: [], strategyType: 'random' });
    setBalancerModalOpen(true);
  };

  const openEditBalancer = (idx: number) => {
    const b = (routing.balancers || [])[idx];
    if (!b) return;
    setEditingBalancerIdx(idx);
    balancerForm.setFieldsValue({
      tag: b.tag,
      selector: b.selector || [],
      strategyType: b.strategy?.type || 'random',
    });
    setBalancerModalOpen(true);
  };

  const handleSaveBalancer = (vals: BalancerFormValues) => {
    const tag = vals.tag.trim();
    if (!tag || tag === 'mcui-api') {
      message.error('请输入有效的负载均衡器 Tag（不能为 mcui-api）');
      return;
    }
    const current = routing.balancers || [];
    if (current.some((b, i) => i !== editingBalancerIdx && b.tag === tag)) {
      message.error(`负载均衡器 "${tag}" 已存在`);
      return;
    }
    const item: XrayRoutingBalancer = {
      tag,
      selector: vals.selector,
      strategy: { type: vals.strategyType || 'random' },
    };
    const next = [...current];
    if (editingBalancerIdx !== null) next[editingBalancerIdx] = item;
    else next.push(item);
    updateLocalRouting({ ...routing, balancers: next });
    setBalancerModalOpen(false);
  };

  const outboundTagOptions = useMemo(
    () =>
      outbounds.map((o) => ({
        label: `${o.tag} (${o.protocol})`,
        value: o.tag,
      })),
    [outbounds],
  );

  const balancerTagOptions = useMemo(
    () =>
      (routing.balancers || []).map((b) => ({
        label: `${b.tag} (${b.selector.join(', ')})`,
        value: b.tag,
      })),
    [routing.balancers],
  );

  const inboundTagOptions = useMemo(
    () =>
      nodeXrayInbounds.map((ib) => ({
        label: `${ib.remark} (${ib.tag} · :${ib.port})`,
        value: ib.tag,
      })),
    [nodeXrayInbounds],
  );

  const clientEmailOptions = useMemo(
    () => clients.map((c) => ({ label: c.email, value: c.email })),
    [clients],
  );

  const dialerProxyOptions = useMemo(() => {
    const currentTag = editingObIdx !== null ? outbounds[editingObIdx]?.tag : undefined;
    return outbounds
      .filter((o) => o.tag && o.tag !== currentTag)
      .map((o) => ({ label: `${o.tag} (${o.protocol})`, value: o.tag }));
  }, [outbounds, editingObIdx]);

  const rules = routing.rules || [];
  const balancers = routing.balancers || [];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mcui-page-header">
        <div>
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            Xray 路由与出站配置
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            按节点编排出站链路（含多跳链式代理 / WARP）与分流规则，支持可视化与 JSON 双模式
          </Typography.Text>
        </div>

        <div className="mcui-filter-bar">
          <Select<number, NodeRoutingOption>
            showSearch
            loading={nodesLoading}
            value={selectedNodeId || undefined}
            onChange={(v) => handleSelectNode(Number(v))}
            placeholder="选择节点"
            style={{ minWidth: 230 }}
            filterOption={(input, option) =>
              (option?.searchText ?? '').toLowerCase().includes(input.trim().toLowerCase())
            }
            options={nodes.map((n) => {
              const xray = n.cores?.find((c) => c.coreType === 'xray');
              return {
                value: n.id,
                label: n.name,
                searchText: `${n.name} ${n.publicHost || ''} ${n.publicIpv4 || ''}`.toLowerCase(),
                online: n.online,
                xrayInstalled: Boolean(xray?.installed),
                xrayVersion: xray?.installedVersion || '',
              };
            })}
            optionRender={(opt) => {
              const d = opt.data;
              return (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Space size={8}>
                    <span className={`mcui-dot ${d.online ? 'mcui-dot-online' : 'mcui-dot-offline'}`} />
                    <span>{d.label}</span>
                  </Space>
                  <Tag color={d.xrayInstalled ? 'geekblue' : 'default'} style={{ marginInlineEnd: 0 }}>
                    {d.xrayInstalled ? d.xrayVersion || 'Xray' : '未装 Xray'}
                  </Tag>
                </div>
              );
            }}
          />

          <Segmented
            value={viewMode}
            onChange={(val) => handleViewModeChange(val as 'visual' | 'json')}
            options={[
              { label: '可视化编排', value: 'visual' },
              { label: 'JSON 配置', value: 'json' },
            ]}
          />

          <Tooltip title="从服务端重新加载">
            <Button icon={<ReloadOutlined />} onClick={() => refetchConfig()} disabled={!selectedNodeId} />
          </Tooltip>

          <Popconfirm
            title="确认重置为 MCUI 内置默认出站与路由配置？"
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

      {!nodesLoading && nodes.length === 0 ? (
        <Card className="mcui-card">
          <Empty description="暂无节点，请先在「节点与内核」中添加节点">
            <Button type="primary" onClick={() => navigate('/nodes')}>
              前往节点管理
            </Button>
          </Empty>
        </Card>
      ) : configLoading ? (
        <Card className="mcui-card">
          <div style={{ padding: 48, textAlign: 'center' }}>
            <Spin />
          </div>
        </Card>
      ) : (
        <>
          {selectedNode && !selectedNodeXraySlot?.installed && (
            <Alert
              type="warning"
              showIcon
              title={`节点「${selectedNode.name}」尚未安装 Xray-core`}
              description="你可以预先保存出站与路由模板；在节点安装 Xray-core 且存在启用入站后，系统会自动下发生效。"
              action={
                <Button size="small" onClick={() => navigate(`/nodes/${selectedNode.id}`)}>
                  去安装 Xray
                </Button>
              }
            />
          )}

          {configData?.isDefault && !dirty && (
            <Alert
              type="info"
              showIcon
              title="当前使用 MCUI 内置默认配置"
              description="默认包含 direct (freedom) 与 blocked (blackhole) 出站，并默认拦截 geoip:private 私有网络访问。添加或修改后点击「保存并下发」即可覆盖。"
            />
          )}

          {viewMode === 'json' ? (
            <Card
              className="mcui-card"
              size="small"
              title={
                <Space size={8}>
                  <CodeOutlined />
                  <span>原始 Xray Outbounds & Routing JSON</span>
                </Space>
              }
              extra={
                <Button
                  size="small"
                  onClick={() => {
                    try {
                      setRawOutboundsJson(JSON.stringify(JSON.parse(rawOutboundsJson), null, 2));
                      setRawRoutingJson(JSON.stringify(JSON.parse(rawRoutingJson), null, 2));
                    } catch {
                      message.error('JSON 语法有误，无法格式化');
                    }
                  }}
                >
                  格式化 JSON
                </Button>
              }
            >
              <div className="mcui-form-grid-2">
                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    outbounds (JSON 数组，第 1 项为默认出站)
                  </Typography.Text>
                  <Input.TextArea
                    className="mono"
                    rows={18}
                    value={rawOutboundsJson}
                    onChange={(e) => {
                      setRawOutboundsJson(e.target.value);
                      setDirty(true);
                    }}
                  />
                </div>
                <div>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                    routing (JSON 对象，内置 mcui-api 规则由 Agent 自动前置)
                  </Typography.Text>
                  <Input.TextArea
                    className="mono"
                    rows={18}
                    value={rawRoutingJson}
                    onChange={(e) => {
                      setRawRoutingJson(e.target.value);
                      setDirty(true);
                    }}
                  />
                </div>
              </div>
            </Card>
          ) : (
            <Card className="mcui-card" size="small">
              <Tabs
                activeKey={activeTab}
                onChange={(k) => setActiveTab(k as 'outbounds' | 'routing')}
                items={[
                  {
                    key: 'outbounds',
                    label: (
                      <Space size={6}>
                        <span>出站配置 (Outbounds)</span>
                        <Tag style={{ marginInlineEnd: 0 }}>{outbounds.length}</Tag>
                      </Space>
                    ),
                    children: (
                      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
                        <div className="mcui-section-header" style={{ flexWrap: 'wrap' }}>
                          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                            列表第 1 项为 Xray 默认出站（未命中任何路由规则的流量从此发出）。保留标签 <code className="mono">mcui-api</code> 不可使用。
                          </Typography.Text>
                          <Space wrap>
                            <Dropdown
                              menu={{
                                items: [
                                  {
                                    key: 'freedom',
                                    label: 'Freedom (直连)',
                                    onClick: () =>
                                      openCreateOutbound({ tag: 'direct', protocol: 'freedom', settings: {} }),
                                  },
                                  {
                                    key: 'blackhole',
                                    label: 'Blackhole (拦截)',
                                    onClick: () =>
                                      openCreateOutbound({
                                        tag: 'blocked',
                                        protocol: 'blackhole',
                                        settings: { response: { type: 'http' } },
                                      }),
                                  },
                                  {
                                    key: 'warp',
                                    label: 'Cloudflare WARP (WireGuard 模板)',
                                    onClick: () =>
                                      openCreateOutbound({
                                        tag: 'warp',
                                        protocol: 'wireguard',
                                        settings: {
                                          secretKey: '',
                                          address: ['172.16.0.2/32', '2606:4700:110:8a36:df92:102a:9602:fa18/128'],
                                          peers: [
                                            {
                                              publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=',
                                              endpoint: 'engage.cloudflareclient.com:2408',
                                              allowedIPs: ['0.0.0.0/0', '::/0'],
                                            },
                                          ],
                                          mtu: 1280,
                                          reserved: [0, 0, 0],
                                          domainStrategy: 'ForceIPv4',
                                        },
                                      }),
                                  },
                                ],
                              }}
                            >
                              <Button icon={<BranchesOutlined />}>快速模板</Button>
                            </Dropdown>
                            <Button icon={<LinkOutlined />} onClick={() => setLinkImportOpen(true)}>
                              导入分享链接
                            </Button>
                            <Button
                              icon={<CloudDownloadOutlined />}
                              disabled={clients.length === 0}
                              onClick={() => {
                                setSelectedImportClientId((prev) => prev ?? clients[0]?.id);
                                setNodeImportOpen(true);
                              }}
                            >
                              从面板节点导入
                            </Button>
                            <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreateOutbound()}>
                              添加出站
                            </Button>
                          </Space>
                        </div>

                        <Table
                          rowKey={(r, i) => `${r.tag}-${i}`}
                          size="small"
                          pagination={false}
                          dataSource={outbounds}
                          scroll={{ x: 760 }}
                          columns={[
                            {
                              title: '优先级',
                              width: 112,
                              render: (_, __, idx) => (
                                <Space size={4}>
                                  <span className="mono">#{idx + 1}</span>
                                  {idx === 0 && (
                                    <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                                      默认出站
                                    </Tag>
                                  )}
                                </Space>
                              ),
                            },
                            {
                              title: 'Tag',
                              dataIndex: 'tag',
                              width: 160,
                              render: (v) => (
                                <Typography.Text strong className="mono">
                                  {v}
                                </Typography.Text>
                              ),
                            },
                            {
                              title: '协议',
                              dataIndex: 'protocol',
                              width: 130,
                              render: (v: string) => {
                                const color =
                                  v === 'freedom'
                                    ? 'green'
                                    : v === 'blackhole'
                                      ? 'red'
                                      : v === 'wireguard'
                                        ? 'purple'
                                        : 'geekblue';
                                return <Tag color={color}>{v}</Tag>;
                              },
                            },
                            {
                              title: '目标 / 摘要',
                              render: (_, r) => (
                                <Typography.Text type="secondary" className="mono" style={{ fontSize: 12.5 }}>
                                  {summarizeOutbound(r)}
                                </Typography.Text>
                              ),
                            },
                            {
                              title: '操作',
                              width: 168,
                              align: 'right',
                              render: (_, r, idx) => (
                                <Space size={2}>
                                  <Tooltip title="上移">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<ArrowUpOutlined />}
                                      disabled={idx === 0}
                                      onClick={() => updateLocalOutbounds(moveItem(outbounds, idx, -1))}
                                    />
                                  </Tooltip>
                                  <Tooltip title="下移">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<ArrowDownOutlined />}
                                      disabled={idx === outbounds.length - 1}
                                      onClick={() => updateLocalOutbounds(moveItem(outbounds, idx, 1))}
                                    />
                                  </Tooltip>
                                  <Tooltip title="编辑">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<EditOutlined />}
                                      onClick={() => openEditOutbound(idx)}
                                    />
                                  </Tooltip>
                                  <Tooltip title="复制一份">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<CopyOutlined />}
                                      onClick={() => openCreateOutbound({ ...r, tag: `${r.tag}-copy` })}
                                    />
                                  </Tooltip>
                                  <Popconfirm
                                    title={`确认删除出站「${r.tag}」？`}
                                    disabled={outbounds.length <= 1}
                                    onConfirm={() =>
                                      updateLocalOutbounds(outbounds.filter((_, i) => i !== idx))
                                    }
                                  >
                                    <Button
                                      size="small"
                                      type="text"
                                      danger
                                      icon={<DeleteOutlined />}
                                      disabled={outbounds.length <= 1}
                                    />
                                  </Popconfirm>
                                </Space>
                              ),
                            },
                          ]}
                        />
                      </Space>
                    ),
                  },
                  {
                    key: 'routing',
                    label: (
                      <Space size={6}>
                        <span>路由规则 (Routing)</span>
                        <Tag style={{ marginInlineEnd: 0 }}>{rules.length}</Tag>
                      </Space>
                    ),
                    children: (
                      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                        <div className="mcui-form-section" style={{ marginBottom: 0 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                            <Space wrap size={16}>
                              <Space size={8}>
                                <Typography.Text strong>域名解析策略 (domainStrategy):</Typography.Text>
                                <Select
                                  style={{ width: 170 }}
                                  value={routing.domainStrategy || 'AsIs'}
                                  onChange={(v) => updateLocalRouting({ ...routing, domainStrategy: v })}
                                  options={[
                                    { value: 'AsIs', label: 'AsIs (仅按域名匹配)' },
                                    { value: 'IPIfNonMatch', label: 'IPIfNonMatch (推荐)' },
                                    { value: 'IPOnDemand', label: 'IPOnDemand (按需解析)' },
                                  ]}
                                />
                              </Space>
                              <Space size={8}>
                                <Typography.Text strong>匹配器 (domainMatcher):</Typography.Text>
                                <Select
                                  style={{ width: 140 }}
                                  value={routing.domainMatcher || 'hybrid'}
                                  onChange={(v) => updateLocalRouting({ ...routing, domainMatcher: v })}
                                  options={[
                                    { value: 'hybrid', label: 'hybrid (推荐)' },
                                    { value: 'linear', label: 'linear' },
                                  ]}
                                />
                              </Space>
                            </Space>

                            <Space wrap>
                              <Dropdown
                                menu={{
                                  items: ROUTING_RULE_PRESETS.map((p) => ({
                                    key: p.key,
                                    label: p.label,
                                    onClick: () => openCreateRule(p.rule),
                                  })),
                                }}
                              >
                                <Button icon={<ImportOutlined />}>快速规则模板</Button>
                              </Dropdown>
                              <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreateRule()}>
                                添加规则
                              </Button>
                            </Space>
                          </div>
                        </div>

                        <Alert
                          type="info"
                          showIcon
                          title="内置规则 #0（mcui-api）：Agent 会自动在规则列表最前插入 inboundTag: [mcui-api] → outboundTag: mcui-api，保障面板流量采集不受影响。"
                        />

                        <Table
                          rowKey={(_, i) => String(i)}
                          size="small"
                          pagination={false}
                          dataSource={rules}
                          scroll={{ x: 760 }}
                          locale={{ emptyText: '暂无自定义路由规则，所有流量将走第 1 个默认出站' }}
                          columns={[
                            {
                              title: '顺序',
                              width: 72,
                              render: (_, __, idx) => <span className="mono">#{idx + 1}</span>,
                            },
                            {
                              title: '目标出站 / 均衡器',
                              width: 180,
                              render: (_, r) => {
                                if (r.balancerTag) {
                                  return <Tag color="purple">balancer: {r.balancerTag}</Tag>;
                                }
                                const ob = outbounds.find((o) => o.tag === r.outboundTag);
                                const color =
                                  ob?.protocol === 'blackhole'
                                    ? 'red'
                                    : ob?.protocol === 'freedom'
                                      ? 'green'
                                      : ob
                                        ? 'blue'
                                        : 'warning';
                                return (
                                  <Tag color={color} className="mono">
                                    {r.outboundTag || '-'}
                                    {!ob && r.outboundTag ? ' (未定义)' : ''}
                                  </Tag>
                                );
                              },
                            },
                            {
                              title: '规则备注',
                              dataIndex: 'ruleTag',
                              width: 130,
                              ellipsis: true,
                              render: (v) => v || <Typography.Text type="secondary">-</Typography.Text>,
                            },
                            {
                              title: '匹配条件',
                              render: (_, r) => (
                                <Typography.Text className="mono" style={{ fontSize: 12.5 }}>
                                  {summarizeRoutingRule(r)}
                                </Typography.Text>
                              ),
                            },
                            {
                              title: '操作',
                              width: 168,
                              align: 'right',
                              render: (_, r, idx) => (
                                <Space size={2}>
                                  <Tooltip title="上移">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<ArrowUpOutlined />}
                                      disabled={idx === 0}
                                      onClick={() =>
                                        updateLocalRouting({ ...routing, rules: moveItem(rules, idx, -1) })
                                      }
                                    />
                                  </Tooltip>
                                  <Tooltip title="下移">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<ArrowDownOutlined />}
                                      disabled={idx === rules.length - 1}
                                      onClick={() =>
                                        updateLocalRouting({ ...routing, rules: moveItem(rules, idx, 1) })
                                      }
                                    />
                                  </Tooltip>
                                  <Tooltip title="编辑">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<EditOutlined />}
                                      onClick={() => openEditRule(idx)}
                                    />
                                  </Tooltip>
                                  <Tooltip title="复制一份">
                                    <Button
                                      size="small"
                                      type="text"
                                      icon={<CopyOutlined />}
                                      onClick={() => openCreateRule({ ...r })}
                                    />
                                  </Tooltip>
                                  <Popconfirm
                                    title="确认删除此路由规则？"
                                    onConfirm={() =>
                                      updateLocalRouting({
                                        ...routing,
                                        rules: rules.filter((_, i) => i !== idx),
                                      })
                                    }
                                  >
                                    <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                                  </Popconfirm>
                                </Space>
                              ),
                            },
                          ]}
                        />

                        <Collapse
                          size="small"
                          items={[
                            {
                              key: 'balancers',
                              label: (
                                <Space size={6}>
                                  <span>负载均衡器 (Balancers)</span>
                                  <Tag style={{ marginInlineEnd: 0 }}>{balancers.length}</Tag>
                                </Space>
                              ),
                              extra: (
                                <Button
                                  size="small"
                                  icon={<PlusOutlined />}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openCreateBalancer();
                                  }}
                                >
                                  添加均衡器
                                </Button>
                              ),
                              children: (
                                <Table
                                  rowKey="tag"
                                  size="small"
                                  pagination={false}
                                  dataSource={balancers}
                                  locale={{ emptyText: '暂无负载均衡器' }}
                                  columns={[
                                    { title: 'Tag', dataIndex: 'tag', render: (v) => <span className="mono">{v}</span> },
                                    {
                                      title: '出站前缀选择器 (selector)',
                                      dataIndex: 'selector',
                                      render: (v: string[]) => (v || []).map((s) => <Tag key={s}>{s}</Tag>),
                                    },
                                    {
                                      title: '调度策略',
                                      render: (_, b) => b.strategy?.type || 'random',
                                    },
                                    {
                                      title: '操作',
                                      width: 100,
                                      align: 'right',
                                      render: (_, __, idx) => (
                                        <Space size={2}>
                                          <Button
                                            size="small"
                                            type="text"
                                            icon={<EditOutlined />}
                                            onClick={() => openEditBalancer(idx)}
                                          />
                                          <Popconfirm
                                            title="确认删除该负载均衡器？"
                                            onConfirm={() =>
                                              updateLocalRouting({
                                                ...routing,
                                                balancers: balancers.filter((_, i) => i !== idx),
                                              })
                                            }
                                          >
                                            <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                                          </Popconfirm>
                                        </Space>
                                      ),
                                    },
                                  ]}
                                />
                              ),
                            },
                          ]}
                        />
                      </Space>
                    ),
                  },
                ]}
              />
            </Card>
          )}
        </>
      )}

      {/* Outbound Editor Modal */}
      <Modal
        title={editingObIdx !== null ? `编辑出站 · ${outbounds[editingObIdx]?.tag}` : '添加出站'}
        open={obModalOpen}
        onCancel={() => setObModalOpen(false)}
        onOk={() => obForm.submit()}
        width={740}
      >
        <div className="mcui-section-header">
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            支持直连、黑洞、WireGuard/WARP 以及 VLESS / VMess / Trojan / SS / SOCKS / HTTP 链式出站
          </Typography.Text>
          <Segmented
            size="small"
            value={obModalMode}
            onChange={(v) => handleObModalModeChange(v as 'form' | 'json')}
            options={[
              {
                label: '可视化表单',
                value: 'form',
                disabled: !STRUCTURED_OUTBOUND_PROTOCOLS.has(watchedObProto.toLowerCase()),
              },
              { label: 'JSON 配置', value: 'json' },
            ]}
          />
        </div>

        <Form form={obForm} layout="vertical" autoComplete="off" onFinish={handleSaveOutboundModal}>
          {obModalMode === 'json' ? (
            <Form.Item
              name="rawOutboundJson"
              label="完整 Outbound JSON"
              rules={[
                {
                  validator: (_, val?: string) => {
                    try {
                      const obj = JSON.parse(val || '{}');
                      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
                        return Promise.reject(new Error('必须是 JSON 对象'));
                      }
                      return Promise.resolve();
                    } catch {
                      return Promise.reject(new Error('JSON 语法无效'));
                    }
                  },
                },
              ]}
            >
              <Input.TextArea className="mono" rows={16} />
            </Form.Item>
          ) : (
            <>
              <div className="mcui-form-section">
                <div className="mcui-form-grid-3">
                  <Form.Item
                    name="tag"
                    label="出站 Tag"
                    rules={[
                      { required: true, message: '请输入唯一 Tag' },
                      {
                        validator: (_, val?: string) =>
                          val?.trim() === 'mcui-api'
                            ? Promise.reject(new Error('mcui-api 为系统保留标签'))
                            : Promise.resolve(),
                      },
                    ]}
                  >
                    <Input className="mono" placeholder="例如: direct / warp / relay-jp" />
                  </Form.Item>
                  <Form.Item name="protocol" label="协议" rules={[{ required: true }]}>
                    <Select
                      options={OUTBOUND_PROTOCOL_OPTIONS}
                      onChange={(proto: string) => {
                        const patch: Partial<OutboundFormValues> = {};
                        if (['vless', 'vmess', 'trojan'].includes(proto) && !obForm.getFieldValue('port')) {
                          patch.port = 443;
                        } else if (proto === 'shadowsocks' && !obForm.getFieldValue('port')) {
                          patch.port = 8388;
                          patch.ssMethod = obForm.getFieldValue('ssMethod') || '2022-blake3-aes-128-gcm';
                        } else if (proto === 'socks' && !obForm.getFieldValue('port')) {
                          patch.port = 1080;
                        } else if (proto === 'http' && !obForm.getFieldValue('port')) {
                          patch.port = 8080;
                        } else if (proto === 'wireguard') {
                          patch.wgMtu = obForm.getFieldValue('wgMtu') || 1420;
                          patch.wgPeerAllowedIPs = obForm.getFieldValue('wgPeerAllowedIPs') || ['0.0.0.0/0', '::/0'];
                        }
                        if (Object.keys(patch).length > 0) {
                          obForm.setFieldsValue(patch);
                        }
                      }}
                    />
                  </Form.Item>
                  <Form.Item name="sendThrough" label="出口 IP (可选)">
                    <Input className="mono" placeholder="0.0.0.0" />
                  </Form.Item>
                </div>
              </div>

              {watchedObProto === 'freedom' && (
                <Card size="small" title="Freedom 直连参数" style={{ marginBottom: 12 }}>
                  <div className="mcui-form-grid-2">
                    <Form.Item name="freedomDomainStrategy" label="域名解析策略 (domainStrategy)">
                      <Select options={FREEDOM_DOMAIN_STRATEGIES.map((v) => ({ value: v, label: v }))} />
                    </Form.Item>
                    <Form.Item name="freedomRedirect" label="重定向地址 (redirect，可选)">
                      <Input className="mono" placeholder="127.0.0.1:8080" />
                    </Form.Item>
                  </div>
                  <Form.Item name="freedomFragmentEnabled" label="启用 TLS/TCP 分片 (Fragment)" valuePropName="checked">
                    <Switch />
                  </Form.Item>
                  {watchedFreedomFrag && (
                    <div className="mcui-form-grid-3">
                      <Form.Item name="freedomFragmentPackets" label="Packets">
                        <Input className="mono" placeholder="tlshello" />
                      </Form.Item>
                      <Form.Item name="freedomFragmentLength" label="Length">
                        <Input className="mono" placeholder="100-200" />
                      </Form.Item>
                      <Form.Item name="freedomFragmentInterval" label="Interval (ms)">
                        <Input className="mono" placeholder="10-20" />
                      </Form.Item>
                    </div>
                  )}
                </Card>
              )}

              {watchedObProto === 'blackhole' && (
                <Card size="small" title="Blackhole 拦截参数" style={{ marginBottom: 12 }}>
                  <Form.Item name="blackholeResponseType" label="拦截响应类型" style={{ marginBottom: 0 }}>
                    <Radio.Group
                      options={[
                        { label: 'none (静默断开)', value: 'none' },
                        { label: 'http (返回 403 Forbidden)', value: 'http' },
                      ]}
                    />
                  </Form.Item>
                </Card>
              )}

              {['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http'].includes(watchedObProto) && (
                <Card size="small" title="上游代理服务器" style={{ marginBottom: 12 }}>
                  <div className="mcui-form-grid-2">
                    <Form.Item name="address" label="服务器地址 (Host / IP)" rules={[{ required: true, message: '请输入服务器地址' }]}>
                      <Input className="mono" placeholder="jp.example.com" />
                    </Form.Item>
                    <Form.Item name="port" label="端口" rules={[{ required: true, message: '请输入端口' }]}>
                      <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                    </Form.Item>
                  </div>

                  {watchedObProto === 'vless' && (
                    <div className="mcui-form-grid-3">
                      <Form.Item name="uuid" label="UUID" rules={[{ required: true, message: '请输入 UUID' }]}>
                        <Input className="mono" />
                      </Form.Item>
                      <Form.Item name="flow" label="Flow">
                        <Select
                          allowClear
                          options={[
                            { value: '', label: '无' },
                            { value: 'xtls-rprx-vision', label: 'xtls-rprx-vision' },
                            { value: 'xtls-rprx-vision-udp443', label: 'xtls-rprx-vision-udp443' },
                          ]}
                        />
                      </Form.Item>
                      <Form.Item name="vlessEncryption" label="Encryption">
                        <Input className="mono" placeholder="none" />
                      </Form.Item>
                    </div>
                  )}

                  {watchedObProto === 'vmess' && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="uuid" label="UUID" rules={[{ required: true, message: '请输入 UUID' }]}>
                        <Input className="mono" />
                      </Form.Item>
                      <Form.Item name="vmessSecurity" label="加密方式">
                        <Select
                          options={['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'].map((v) => ({
                            value: v,
                            label: v,
                          }))}
                        />
                      </Form.Item>
                    </div>
                  )}

                  {watchedObProto === 'trojan' && (
                    <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
                      <Input className="mono" />
                    </Form.Item>
                  )}

                  {watchedObProto === 'shadowsocks' && (
                    <>
                      <div className="mcui-form-grid-2">
                        <Form.Item name="ssMethod" label="加密方式" rules={[{ required: true }]}>
                          <Select
                            options={[
                              '2022-blake3-aes-128-gcm',
                              '2022-blake3-aes-256-gcm',
                              '2022-blake3-chacha20-poly1305',
                              'aes-256-gcm',
                              'aes-128-gcm',
                              'chacha20-ietf-poly1305',
                            ].map((v) => ({ value: v, label: v }))}
                          />
                        </Form.Item>
                        <Form.Item name="password" label="密码 / PSK" rules={[{ required: true, message: '请输入密码' }]}>
                          <Input className="mono" />
                        </Form.Item>
                      </div>
                      <div className="mcui-form-grid-2">
                        <Form.Item name="ssUot" label="UDP over TCP (UoT)" valuePropName="checked" style={{ marginBottom: 0 }}>
                          <Switch />
                        </Form.Item>
                        <Form.Item name="ssUotVersion" label="UoT 版本" style={{ marginBottom: 0 }}>
                          <Select options={[{ value: 1, label: 'v1' }, { value: 2, label: 'v2' }]} />
                        </Form.Item>
                      </div>
                    </>
                  )}

                  {(watchedObProto === 'socks' || watchedObProto === 'http') && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="username" label="用户名 (可选)" style={{ marginBottom: 0 }}>
                        <Input className="mono" />
                      </Form.Item>
                      <Form.Item name="password" label="密码 (可选)" style={{ marginBottom: 0 }}>
                        <Input.Password className="mono" />
                      </Form.Item>
                    </div>
                  )}
                </Card>
              )}

              {['vless', 'vmess', 'trojan'].includes(watchedObProto) && (
                <Card size="small" title="传输层与安全层 (StreamSettings)" style={{ marginBottom: 12 }}>
                  <div className="mcui-form-grid-2">
                    <Form.Item name="network" label="传输层 (Network)">
                      <Select
                        options={[
                          { value: 'tcp', label: 'TCP (Raw)' },
                          { value: 'ws', label: 'WebSocket (WS)' },
                          { value: 'grpc', label: 'gRPC' },
                          { value: 'xhttp', label: 'XHTTP (SplitHTTP)' },
                          { value: 'httpupgrade', label: 'HTTPUpgrade' },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item name="security" label="安全层 (Security)">
                      <Select
                        options={[
                          { value: 'none', label: '无加密 (None)' },
                          { value: 'tls', label: 'TLS' },
                          { value: 'reality', label: 'REALITY' },
                        ]}
                      />
                    </Form.Item>
                  </div>

                  {watchedObNet === 'ws' && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="wsPath" label="WS Path">
                        <Input className="mono" placeholder="/" />
                      </Form.Item>
                      <Form.Item name="wsHost" label="WS Host">
                        <Input className="mono" placeholder="cdn.example.com" />
                      </Form.Item>
                    </div>
                  )}
                  {watchedObNet === 'grpc' && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="grpcServiceName" label="gRPC ServiceName">
                        <Input className="mono" placeholder="grpc" />
                      </Form.Item>
                      <Form.Item name="grpcAuthority" label="Authority (可选)">
                        <Input className="mono" />
                      </Form.Item>
                    </div>
                  )}
                  {watchedObNet === 'xhttp' && (
                    <div className="mcui-form-grid-3">
                      <Form.Item name="xhttpPath" label="XHTTP Path">
                        <Input className="mono" placeholder="/" />
                      </Form.Item>
                      <Form.Item name="xhttpHost" label="Host (可选)">
                        <Input className="mono" />
                      </Form.Item>
                      <Form.Item name="xhttpMode" label="Mode">
                        <Select options={['auto', 'packet-up', 'stream-up', 'stream-one'].map((v) => ({ value: v, label: v }))} />
                      </Form.Item>
                    </div>
                  )}
                  {watchedObNet === 'httpupgrade' && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="httpupgradePath" label="HTTPUpgrade Path">
                        <Input className="mono" placeholder="/" />
                      </Form.Item>
                      <Form.Item name="httpupgradeHost" label="Host">
                        <Input className="mono" />
                      </Form.Item>
                    </div>
                  )}

                  {watchedObSec === 'tls' && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="tlsServerName" label="SNI">
                        <Input className="mono" placeholder="example.com" />
                      </Form.Item>
                      <Form.Item name="tlsFingerprint" label="uTLS 指纹">
                        <Select
                          allowClear
                          options={['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'random', 'randomized'].map(
                            (v) => ({ value: v, label: v }),
                          )}
                        />
                      </Form.Item>
                      <Form.Item name="tlsAlpn" label="ALPN">
                        <Select mode="tags" options={['h2', 'http/1.1', 'h3'].map((v) => ({ value: v, label: v }))} />
                      </Form.Item>
                      <Form.Item name="tlsAllowInsecure" label="跳过证书校验 (allowInsecure)" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                    </div>
                  )}

                  {watchedObSec === 'reality' && (
                    <div className="mcui-form-grid-2">
                      <Form.Item name="realityServerName" label="SNI 域名" rules={[{ required: true }]}>
                        <Input className="mono" placeholder="www.microsoft.com" />
                      </Form.Item>
                      <Form.Item name="realityFingerprint" label="uTLS 指纹">
                        <Select
                          options={['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'random', 'randomized'].map(
                            (v) => ({ value: v, label: v }),
                          )}
                        />
                      </Form.Item>
                      <Form.Item name="realityPublicKey" label="PublicKey" rules={[{ required: true }]}>
                        <Input className="mono" />
                      </Form.Item>
                      <Form.Item name="realityShortId" label="Short ID">
                        <Input className="mono" />
                      </Form.Item>
                      <Form.Item name="realitySpiderX" label="SpiderX">
                        <Input className="mono" placeholder="/" />
                      </Form.Item>
                    </div>
                  )}
                </Card>
              )}

              {watchedObProto === 'wireguard' && (
                <Card size="small" title="WireGuard / WARP 参数" style={{ marginBottom: 12 }}>
                  <div className="mcui-form-grid-2">
                    <Form.Item name="wgSecretKey" label="私钥 (secretKey)" rules={[{ required: true }]}>
                      <Input className="mono" />
                    </Form.Item>
                    <Form.Item name="wgPeerPublicKey" label="对端公钥 (peer.publicKey)" rules={[{ required: true }]}>
                      <Input className="mono" />
                    </Form.Item>
                    <Form.Item name="wgPeerEndpoint" label="Endpoint" rules={[{ required: true }]}>
                      <Input className="mono" placeholder="engage.cloudflareclient.com:2408" />
                    </Form.Item>
                    <Form.Item name="wgAddress" label="本地接口 IP (address)">
                      <Select mode="tags" placeholder="172.16.0.2/32" />
                    </Form.Item>
                    <Form.Item name="wgMtu" label="MTU">
                      <InputNumber min={1280} max={1500} style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item name="wgReserved" label="Reserved (如 0, 0, 0)">
                      <Input className="mono" placeholder="0, 0, 0" />
                    </Form.Item>
                    <Form.Item name="wgDomainStrategy" label="domainStrategy">
                      <Select allowClear options={FREEDOM_DOMAIN_STRATEGIES.map((v) => ({ value: v, label: v }))} />
                    </Form.Item>
                    <Form.Item name="wgPeerAllowedIPs" label="AllowedIPs">
                      <Select mode="tags" />
                    </Form.Item>
                  </div>
                </Card>
              )}

              {watchedObProto === 'dns' && (
                <Card size="small" title="DNS 出站参数" style={{ marginBottom: 12 }}>
                  <div className="mcui-form-grid-2">
                    <Form.Item name="dnsNetwork" label="Network">
                      <Select allowClear options={[{ value: 'tcp', label: 'tcp' }, { value: 'udp', label: 'udp' }]} />
                    </Form.Item>
                    <Form.Item name="dnsAddress" label="DNS Server IP">
                      <Input className="mono" placeholder="1.1.1.1" />
                    </Form.Item>
                    <Form.Item name="dnsPort" label="Port">
                      <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item name="dnsNonIPQuery" label="nonIPQuery">
                      <Select options={[{ value: 'drop', label: 'drop' }, { value: 'skip', label: 'skip' }]} />
                    </Form.Item>
                  </div>
                </Card>
              )}

              {watchedObProto === 'loopback' && (
                <Card size="small" title="Loopback 参数" style={{ marginBottom: 12 }}>
                  <Form.Item name="loopbackInboundTag" label="目标入站 Tag (inboundTag)" rules={[{ required: true }]}>
                    <Input className="mono" />
                  </Form.Item>
                </Card>
              )}

              <Collapse
                size="small"
                items={[
                  {
                    key: 'chain-mux',
                    label: '链式跳转 (dialerProxy) 与多路复用 (Mux)',
                    forceRender: true,
                    children: (
                      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                        <div className="mcui-form-grid-2">
                          <Form.Item
                            name="dialerProxy"
                            label="前置代理出站 (sockopt.dialerProxy)"
                            extra="实现多跳链式代理：本出站流量先经指定出站转发"
                          >
                            <Select allowClear placeholder="不使用前置代理" options={dialerProxyOptions} />
                          </Form.Item>
                          <Form.Item name="tcpFastOpen" label="TCP Fast Open" valuePropName="checked">
                            <Switch />
                          </Form.Item>
                        </div>
                        <Form.Item name="muxEnabled" label="启用 Mux 多路复用" valuePropName="checked">
                          <Switch />
                        </Form.Item>
                        {watchedMuxEnabled && (
                          <div className="mcui-form-grid-3">
                            <Form.Item name="muxConcurrency" label="Concurrency">
                              <InputNumber min={-1} max={1024} style={{ width: '100%' }} />
                            </Form.Item>
                            <Form.Item name="muxXudpConcurrency" label="xudpConcurrency">
                              <InputNumber min={0} max={1024} style={{ width: '100%' }} />
                            </Form.Item>
                            <Form.Item name="muxXudpProxyUDP443" label="xudpProxyUDP443">
                              <Select
                                options={[
                                  { value: 'reject', label: 'reject' },
                                  { value: 'allow', label: 'allow' },
                                  { value: 'skip', label: 'skip' },
                                ]}
                              />
                            </Form.Item>
                          </div>
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            </>
          )}
        </Form>
      </Modal>

      {/* Import Share Link Modal */}
      <Modal
        title="从分享链接导入出站"
        open={linkImportOpen}
        onCancel={() => setLinkImportOpen(false)}
        onOk={handleImportShareLink}
        okText="解析并编辑"
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            支持导入 <code className="mono">vless://</code>、<code className="mono">vmess://</code>、
            <code className="mono">trojan://</code>、<code className="mono">ss://</code>、
            <code className="mono">socks://</code>、<code className="mono">http://</code> 链接。
          </Typography.Text>
          <Input
            placeholder="自定义出站 Tag（可选，留空自动使用链接备注）"
            value={shareLinkTag}
            onChange={(e) => setShareLinkTag(e.target.value)}
            className="mono"
          />
          <Input.TextArea
            rows={4}
            className="mono"
            placeholder="粘贴分享链接..."
            value={shareLinkInput}
            onChange={(e) => setShareLinkInput(e.target.value)}
          />
        </Space>
      </Modal>

      {/* Import from Panel Node Modal (Distributed 3x-ui Chaining) */}
      <Modal
        title="从 MCUI 已有节点入站生成链式出站"
        open={nodeImportOpen}
        onCancel={() => setNodeImportOpen(false)}
        footer={null}
        width={680}
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            选择一个已绑定目标节点入站的客户端账号，自动生成指向对应节点的链式出站配置（自动包含 REALITY 公钥、VLESS Encryption 与 SS 2022 派生密钥）。
          </Typography.Text>
          <Select
            showSearch
            style={{ width: '100%' }}
            placeholder="选择客户端账号"
            value={selectedImportClientId}
            onChange={setSelectedImportClientId}
            options={clients.map((c) => ({
              value: c.id,
              label: `${c.email} (绑定 ${c.inboundIds?.length || 0} 个入站)`,
            }))}
          />
          {importLinksLoading ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <Spin />
            </div>
          ) : (
            <Table
              rowKey="inboundId"
              size="small"
              pagination={false}
              dataSource={(importClientLinks?.linkItems || []).filter((item) => item.coreType === 'xray')}
              locale={{ emptyText: '该客户端暂未绑定可用的 Xray 入站' }}
              columns={[
                { title: '节点', dataIndex: 'nodeName' },
                { title: '入站', dataIndex: 'inboundRemark' },
                {
                  title: '协议 / 端口',
                  render: (_, r) => (
                    <span className="mono">
                      {r.protocol} :{r.port}
                    </span>
                  ),
                },
                {
                  title: '操作',
                  width: 96,
                  align: 'right',
                  render: (_, r) => (
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => {
                        try {
                          const ob = parseShareLinkToOutbound(r.link, `to-${r.nodeName}-${r.port}`);
                          setNodeImportOpen(false);
                          openCreateOutbound(ob);
                        } catch (e) {
                          message.error(e instanceof Error ? e.message : '转换失败');
                        }
                      }}
                    >
                      导入出站
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </Space>
      </Modal>

      {/* Routing Rule Editor Modal */}
      <Modal
        title={editingRuleIdx !== null ? `编辑路由规则 #${editingRuleIdx + 1}` : '添加路由规则'}
        open={ruleModalOpen}
        onCancel={() => setRuleModalOpen(false)}
        onOk={() => ruleForm.submit()}
        width={680}
      >
        <div className="mcui-section-header">
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            匹配条件之间为「同时满足 (AND)」关系，同一字段内的多项为「任一满足 (OR)」
          </Typography.Text>
          <Segmented
            size="small"
            value={ruleModalMode}
            onChange={(v) => handleRuleModalModeChange(v as 'form' | 'json')}
            options={[
              { label: '可视化表单', value: 'form' },
              { label: 'JSON 配置', value: 'json' },
            ]}
          />
        </div>

        <Form form={ruleForm} layout="vertical" autoComplete="off" onFinish={handleSaveRuleModal}>
          {ruleModalMode === 'json' ? (
            <Form.Item
              name="rawRuleJson"
              label="Routing Rule JSON"
              rules={[
                {
                  validator: (_, val?: string) => {
                    try {
                      const obj = JSON.parse(val || '{}');
                      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
                        return Promise.reject(new Error('必须是 JSON 对象'));
                      }
                      return Promise.resolve();
                    } catch {
                      return Promise.reject(new Error('JSON 语法无效'));
                    }
                  },
                },
              ]}
            >
              <Input.TextArea className="mono" rows={14} />
            </Form.Item>
          ) : (
            <>
              <div className="mcui-form-section">
                <div className="mcui-form-grid-3">
                  <Form.Item name="targetType" label="路由目标类型">
                    <Select
                      options={[
                        { value: 'outbound', label: '出站 (outboundTag)' },
                        { value: 'balancer', label: '均衡器 (balancerTag)' },
                      ]}
                    />
                  </Form.Item>
                  {watchedRuleTargetType === 'balancer' ? (
                    <Form.Item
                      name="balancerTag"
                      label="目标均衡器"
                      rules={[{ required: true, message: '请选择负载均衡器' }]}
                    >
                      <Select options={balancerTagOptions} placeholder="选择负载均衡器" />
                    </Form.Item>
                  ) : (
                    <Form.Item
                      name="outboundTag"
                      label="目标出站"
                      rules={[{ required: true, message: '请选择目标出站' }]}
                    >
                      <Select options={outboundTagOptions} placeholder="选择出站" />
                    </Form.Item>
                  )}
                  <Form.Item name="ruleTag" label="规则备注 (可选)">
                    <Input placeholder="例如: OpenAI 分流" />
                  </Form.Item>
                </div>
              </div>

              <div className="mcui-form-grid-2">
                <Form.Item
                  name="inboundTag"
                  label="入站标签 (inboundTag)"
                  extra="留空则匹配所有用户入站"
                >
                  <Select mode="tags" allowClear placeholder="选择本节点 Xray 入站" options={inboundTagOptions} />
                </Form.Item>
                <Form.Item name="user" label="用户邮箱 (user)">
                  <Select mode="tags" allowClear placeholder="按绑定客户端 Email 匹配" options={clientEmailOptions} />
                </Form.Item>
              </div>

              <Form.Item
                name="domain"
                label="域名匹配 (domain)"
                extra="支持 geosite:openai、domain:example.com、full:a.com、regexp:...、keyword:..."
              >
                <Select mode="tags" tokenSeparators={[',', '\n', ' ']} placeholder="输入后回车添加多项" />
              </Form.Item>

              <Form.Item
                name="ip"
                label="目标 IP / CIDR (ip)"
                extra="支持 geoip:private、geoip:cn、1.1.1.0/24 等"
              >
                <Select mode="tags" tokenSeparators={[',', '\n', ' ']} placeholder="输入后回车添加多项" />
              </Form.Item>

              <div className="mcui-form-grid-3">
                <Form.Item name="port" label="目标端口 (port)">
                  <Input className="mono" placeholder="53,443,1000-2000" />
                </Form.Item>
                <Form.Item name="sourcePort" label="源端口 (sourcePort)">
                  <Input className="mono" placeholder="10000-20000" />
                </Form.Item>
                <Form.Item name="network" label="传输协议 (network)">
                  <Select
                    allowClear
                    placeholder="全部"
                    options={[
                      { value: 'tcp', label: 'tcp' },
                      { value: 'udp', label: 'udp' },
                      { value: 'tcp,udp', label: 'tcp,udp' },
                    ]}
                  />
                </Form.Item>
              </div>

              <div className="mcui-form-grid-2">
                <Form.Item name="protocol" label="嗅探协议 (protocol)">
                  <Select
                    mode="tags"
                    allowClear
                    options={['http', 'tls', 'bittorrent', 'quic'].map((v) => ({ value: v, label: v }))}
                  />
                </Form.Item>
                <Form.Item name="source" label="来源 IP / CIDR (source)">
                  <Select mode="tags" tokenSeparators={[',', '\n', ' ']} placeholder="输入来源 IP 后回车" />
                </Form.Item>
              </div>
            </>
          )}
        </Form>
      </Modal>

      {/* Balancer Modal */}
      <Modal
        title={editingBalancerIdx !== null ? '编辑负载均衡器' : '添加负载均衡器'}
        open={balancerModalOpen}
        onCancel={() => setBalancerModalOpen(false)}
        onOk={() => balancerForm.submit()}
      >
        <Form form={balancerForm} layout="vertical" onFinish={handleSaveBalancer}>
          <Form.Item name="tag" label="均衡器 Tag" rules={[{ required: true, message: '请输入 Tag' }]}>
            <Input className="mono" placeholder="例如: hk-balance" />
          </Form.Item>
          <Form.Item
            name="selector"
            label="出站 Tag 前缀列表 (selector)"
            rules={[{ required: true, message: '至少输入一个出站前缀' }]}
            extra="匹配所有以指定前缀开头的出站 Tag"
          >
            <Select mode="tags" options={outbounds.map((o) => ({ value: o.tag, label: o.tag }))} />
          </Form.Item>
          <Form.Item name="strategyType" label="调度策略 (strategy.type)">
            <Select
              options={[
                { value: 'random', label: 'random (随机)' },
                { value: 'roundRobin', label: 'roundRobin (轮询)' },
                { value: 'leastPing', label: 'leastPing (最低延迟)' },
                { value: 'leastLoad', label: 'leastLoad (最低负载)' },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
