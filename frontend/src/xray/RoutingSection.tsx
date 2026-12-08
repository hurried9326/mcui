import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ImportOutlined,
  PlusOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  AutoComplete,
  Button,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useMemo, useState } from 'react';
import { copyToClipboard, type XrayRoutingRule } from '../api';
import { useI18n } from '../i18n';
import {
  getBlockDomainsOptions,
  getDomainsOptions,
  getIpsOptions,
  getRoutingRulePresets,
  ROUTING_DOMAIN_STRATEGIES,
  SERVICES_OPTIONS,
} from './constants';
import { parseCommaList, summarizeRoutingRule, validateRoutingRule } from './outboundAdapter';
import {
  BITTORRENT_PROTOCOLS,
  blockedSettings,
  directSettings,
  getDefaultOutboundTag,
  ipv4Settings,
  ruleGetter,
  ruleSetter,
  setDefaultOutboundTag,
  syncOutbound,
} from './templateHelpers';
import type { XrayTemplateState } from './types';

const { Text } = Typography;

export interface RoutingSectionProps {
  template: XrayTemplateState;
  mutateTemplate: (mutator: (draft: XrayTemplateState) => void) => void;
  inboundTagOptions: { label: string; value: string }[];
  clientEmailOptions: { label: string; value: string }[];
}

interface RuleFormState {
  enabled: boolean;
  comment?: string;
  targetType: 'outbound' | 'balancer';
  outboundTag?: string;
  balancerTag?: string;
  inboundTag?: string[];
  protocol?: string[];
  network?: string;
  domain?: string[];
  ip?: string[];
  port?: string;
  sourceIP?: string;
  sourcePort?: string;
  localPort?: string;
  vlessRoute?: string;
  user?: string[];
  attrs?: { key: string; value: string }[];
}

function dedupeOptions(
  lists: { label: string; value: string }[][],
): { label: string; value: string }[] {
  const seen = new Set<string>();
  const out: { label: string; value: string }[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (!seen.has(item.value)) {
        seen.add(item.value);
        out.push(item);
      }
    }
  }
  return out;
}

function extractRuleForm(rule?: XrayRoutingRule | null): RuleFormState {
  if (!rule) {
    return {
      enabled: true,
      comment: '',
      targetType: 'outbound',
      outboundTag: 'direct',
      inboundTag: [],
      protocol: [],
      network: '',
      domain: [],
      ip: [],
      user: [],
      attrs: [],
    };
  }
  const hasBalancer = Boolean(rule.balancerTag?.trim());
  const sourceArr = rule.sourceIP ?? rule.source;
  return {
    enabled: rule.enabled !== false,
    comment: rule.comment || '',
    targetType: hasBalancer ? 'balancer' : 'outbound',
    outboundTag: rule.outboundTag || '',
    balancerTag: rule.balancerTag || '',
    inboundTag: rule.inboundTag ? [...rule.inboundTag] : [],
    protocol: rule.protocol ? [...rule.protocol] : [],
    network: rule.network || '',
    domain: rule.domain ? [...rule.domain] : [],
    ip: rule.ip ? [...rule.ip] : [],
    port: rule.port || '',
    sourceIP: Array.isArray(sourceArr) ? sourceArr.join(', ') : '',
    sourcePort: rule.sourcePort || '',
    localPort: rule.localPort || '',
    vlessRoute: rule.vlessRoute || '',
    user: rule.user ? [...rule.user] : [],
    attrs: rule.attrs
      ? Object.entries(rule.attrs).map(([key, value]) => ({ key, value: String(value) }))
      : [],
  };
}

function buildRuleFromForm(vals: RuleFormState): XrayRoutingRule {
  const rule: XrayRoutingRule = {
    type: 'field',
    enabled: vals.enabled !== false,
  };
  if (vals.comment?.trim()) rule.comment = vals.comment.trim();
  if (vals.targetType === 'balancer') {
    rule.balancerTag = (vals.balancerTag || '').trim();
  } else {
    rule.outboundTag = (vals.outboundTag || '').trim();
  }
  if (vals.inboundTag && vals.inboundTag.length > 0) rule.inboundTag = vals.inboundTag;
  if (vals.protocol && vals.protocol.length > 0) rule.protocol = vals.protocol;
  if (vals.network?.trim()) rule.network = vals.network.trim();
  if (vals.domain && vals.domain.length > 0) rule.domain = vals.domain;
  if (vals.ip && vals.ip.length > 0) rule.ip = vals.ip;
  if (vals.port?.trim()) rule.port = vals.port.trim();
  const srcList = parseCommaList(vals.sourceIP);
  if (srcList.length > 0) rule.sourceIP = srcList;
  if (vals.sourcePort?.trim()) rule.sourcePort = vals.sourcePort.trim();
  if (vals.localPort?.trim()) rule.localPort = vals.localPort.trim();
  if (vals.vlessRoute?.trim()) rule.vlessRoute = vals.vlessRoute.trim();
  if (vals.user && vals.user.length > 0) rule.user = vals.user;
  if (vals.attrs && vals.attrs.length > 0) {
    const attrs: Record<string, string> = {};
    for (const pair of vals.attrs) {
      if (pair?.key?.trim()) {
        attrs[pair.key.trim()] = pair.value ?? '';
      }
    }
    if (Object.keys(attrs).length > 0) rule.attrs = attrs;
  }
  return rule;
}

export default function RoutingSection({
  template,
  mutateTemplate,
  inboundTagOptions,
  clientEmailOptions,
}: RoutingSectionProps) {
  const { tx } = useI18n();
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [ruleTab, setRuleTab] = useState<'form' | 'json'>('form');
  const [ruleJsonText, setRuleJsonText] = useState('');
  const [ruleForm] = Form.useForm<RuleFormState>();

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [importJsonText, setImportJsonText] = useState('');

  const ipsOptions = useMemo(() => getIpsOptions(tx), [tx]);
  const domainsOptions = useMemo(() => getDomainsOptions(tx), [tx]);
  const blockDomainsOptions = useMemo(() => getBlockDomainsOptions(tx), [tx]);
  const routingRulePresets = useMemo(() => getRoutingRulePresets(tx), [tx]);
  const allDomainOptions = useMemo(
    () => dedupeOptions([domainsOptions, blockDomainsOptions, SERVICES_OPTIONS]),
    [domainsOptions, blockDomainsOptions],
  );

  const targetType = Form.useWatch('targetType', ruleForm) || 'outbound';

  const rules = template.routing?.rules || [];
  const balancers = template.routing?.balancers || [];
  const domainStrategy = template.routing?.domainStrategy || 'IPIfNonMatch';

  const defaultOutboundTag = getDefaultOutboundTag(template);
  const outboundTagOptions = useMemo(() => {
    const tags = new Set<string>(['direct', 'blocked']);
    for (const o of template.outbounds || []) {
      if (o?.tag && o.tag !== 'mcui-api') tags.add(o.tag);
    }
    return [...tags].map((value) => ({ value, label: value }));
  }, [template.outbounds]);

  const balancerTagOptions = useMemo(
    () =>
      balancers
        .map((b) => b.tag)
        .filter(Boolean)
        .map((value) => ({ value, label: value })),
    [balancers],
  );

  const blockedIPs = ruleGetter(template, 'blocked', 'ip');
  const blockedDomains = ruleGetter(template, 'blocked', 'domain');
  const blockedProtocols = ruleGetter(template, 'blocked', 'protocol');
  const directIPs = ruleGetter(template, 'direct', 'ip');
  const directDomains = ruleGetter(template, 'direct', 'domain');
  const ipv4Domains = ruleGetter(template, 'IPv4', 'domain');
  const torrentBlocked = BITTORRENT_PROTOCOLS.every((p) => blockedProtocols.includes(p));

  const openAddRule = () => {
    setEditingRuleIdx(null);
    setRuleTab('form');
    const init = extractRuleForm(null);
    ruleForm.resetFields();
    ruleForm.setFieldsValue(init);
    setRuleJsonText(JSON.stringify(buildRuleFromForm(init), null, 2));
    setRuleModalOpen(true);
  };

  const openEditRule = (idx: number) => {
    const rule = rules[idx];
    if (!rule) return;
    setEditingRuleIdx(idx);
    setRuleTab('form');
    const init = extractRuleForm(rule);
    ruleForm.resetFields();
    ruleForm.setFieldsValue(init);
    setRuleJsonText(JSON.stringify(rule, null, 2));
    setRuleModalOpen(true);
  };

  useEffect(() => {
    if (!ruleModalOpen) setRuleTab('form');
  }, [ruleModalOpen]);

  const handleRuleTabChange = (key: string) => {
    const next = key as 'form' | 'json';
    if (next === 'json' && ruleTab === 'form') {
      const built = buildRuleFromForm(ruleForm.getFieldsValue(true));
      setRuleJsonText(JSON.stringify(built, null, 2));
    } else if (next === 'form' && ruleTab === 'json') {
      try {
        const parsed = JSON.parse(ruleJsonText) as XrayRoutingRule;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(tx('规则 JSON 必须是对象', 'Rule JSON must be an object'));
        }
        ruleForm.resetFields();
        ruleForm.setFieldsValue(extractRuleForm(parsed));
      } catch (err) {
        message.error(err instanceof Error ? err.message : tx('规则 JSON 格式错误', 'Invalid rule JSON format'));
        return;
      }
    }
    setRuleTab(next);
  };

  const saveRule = (nextRule: XrayRoutingRule) => {
    const err = validateRoutingRule(nextRule, tx);
    if (err) {
      message.error(err);
      return;
    }
    mutateTemplate((draft) => {
      if (!draft.routing) draft.routing = { rules: [] };
      if (!Array.isArray(draft.routing.rules)) draft.routing.rules = [];
      if (editingRuleIdx === null) {
        draft.routing.rules.push(nextRule);
      } else {
        draft.routing.rules[editingRuleIdx] = nextRule;
      }
      if (nextRule.outboundTag === 'direct') syncOutbound(draft, 'direct', directSettings);
      if (nextRule.outboundTag === 'blocked') syncOutbound(draft, 'blocked', blockedSettings);
    });
    setRuleModalOpen(false);
    message.success(
      editingRuleIdx === null ? tx('已添加路由规则', 'Routing rule added') : tx('已更新路由规则', 'Routing rule updated'),
    );
  };

  const handleRuleModalOk = async () => {
    if (ruleTab === 'json') {
      try {
        const parsed = JSON.parse(ruleJsonText) as XrayRoutingRule;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(tx('规则 JSON 必须是对象', 'Rule JSON must be an object'));
        }
        saveRule({ type: 'field', ...parsed });
      } catch (err) {
        message.error(err instanceof Error ? err.message : tx('JSON 解析失败', 'Failed to parse JSON'));
      }
      return;
    }
    const vals = await ruleForm.validateFields();
    saveRule(buildRuleFromForm(vals));
  };

  const applyPreset = (presetKey: string) => {
    const preset = routingRulePresets.find((p) => p.key === presetKey);
    if (!preset) return;
    mutateTemplate((draft) => {
      if (!draft.routing) draft.routing = { rules: [] };
      if (!Array.isArray(draft.routing.rules)) draft.routing.rules = [];
      const cloned = JSON.parse(JSON.stringify(preset.rule)) as XrayRoutingRule;
      draft.routing.rules.push(cloned);
      if (cloned.outboundTag === 'direct') syncOutbound(draft, 'direct', directSettings);
      if (cloned.outboundTag === 'blocked') syncOutbound(draft, 'blocked', blockedSettings);
    });
    message.success(tx(`已追加预设规则：${preset.label}`, `Added preset rule: ${preset.label}`));
  };

  const handleImportRulesJson = () => {
    try {
      const parsed = JSON.parse(importJsonText);
      const list = Array.isArray(parsed)
        ? (parsed as XrayRoutingRule[])
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as any).rules)
          ? ((parsed as any).rules as XrayRoutingRule[])
          : null;
      if (!list) {
        throw new Error(
          tx('请输入规则 JSON 数组，或包含 rules 数组的对象', 'Please enter a rules JSON array or an object containing a rules array'),
        );
      }
      for (let i = 0; i < list.length; i += 1) {
        const err = validateRoutingRule(list[i], tx);
        if (err) throw new Error(tx(`第 ${i + 1} 条规则无效：${err}`, `Rule #${i + 1} is invalid: ${err}`));
      }
      mutateTemplate((draft) => {
        if (!draft.routing) draft.routing = { rules: [] };
        const normalized = list.map((r) => ({ type: 'field', enabled: r.enabled !== false, ...r }));
        draft.routing.rules =
          importMode === 'replace' ? normalized : [...(draft.routing.rules || []), ...normalized];
      });
      setImportModalOpen(false);
      setImportJsonText('');
      message.success(
        importMode === 'replace'
          ? tx(`已覆盖导入 ${list.length} 条规则`, `Replaced with ${list.length} imported rules`)
          : tx(`已追加导入 ${list.length} 条规则`, `Appended ${list.length} imported rules`),
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : tx('规则 JSON 导入失败', 'Failed to import rules JSON'));
    }
  };

  const moveRule = (idx: number, delta: number) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= rules.length) return;
    mutateTemplate((draft) => {
      const arr = draft.routing?.rules || [];
      const [item] = arr.splice(idx, 1);
      arr.splice(nextIdx, 0, item);
    });
  };

  const ruleColumns: ColumnsType<XrayRoutingRule & { __idx: number }> = [
    {
      title: tx('启用', 'Enabled'),
      width: 68,
      render: (_, row) => (
        <Switch
          size="small"
          checked={row.enabled !== false}
          onChange={(checked) => {
            mutateTemplate((draft) => {
              const target = draft.routing?.rules?.[row.__idx];
              if (target) target.enabled = checked;
            });
          }}
        />
      ),
    },
    {
      title: tx('顺序', 'Order'),
      width: 100,
      render: (_, row) => (
        <Space size={2}>
          <Text type="secondary">#{row.__idx + 1}</Text>
          <Button
            type="text"
            size="small"
            icon={<ArrowUpOutlined />}
            disabled={row.__idx === 0}
            onClick={() => moveRule(row.__idx, -1)}
          />
          <Button
            type="text"
            size="small"
            icon={<ArrowDownOutlined />}
            disabled={row.__idx === rules.length - 1}
            onClick={() => moveRule(row.__idx, 1)}
          />
        </Space>
      ),
    },
    {
      title: tx('目标出站 / 均衡器', 'Target Outbound / Balancer'),
      width: 170,
      render: (_, row) => {
        if (row.balancerTag) {
          return <Tag color="purple">{tx('均衡', 'Balancer')}: {row.balancerTag}</Tag>;
        }
        const tag = row.outboundTag || '-';
        const color = tag === 'blocked' ? 'red' : tag === 'direct' ? 'green' : 'blue';
        return <Tag color={color}>{tag}</Tag>;
      },
    },
    {
      title: tx('匹配条件与备注', 'Matchers & Note'),
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            {row.enabled === false && <Tag color="default">{tx('已禁用', 'Disabled')}</Tag>}
            {row.comment && <Tag color="cyan">{row.comment}</Tag>}
          </Space>
          <Text style={{ fontSize: 13 }} type={row.enabled === false ? 'secondary' : undefined}>
            {summarizeRoutingRule(row, tx)}
          </Text>
        </Space>
      ),
    },
    {
      title: tx('操作', 'Actions'),
      width: 155,
      render: (_, row) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditRule(row.__idx)}>
            {tx('编辑', 'Edit')}
          </Button>
          <Button
            type="link"
            size="small"
            onClick={() => {
              mutateTemplate((draft) => {
                if (!draft.routing) draft.routing = { rules: [] };
                if (!Array.isArray(draft.routing.rules)) draft.routing.rules = [];
                const clone = JSON.parse(JSON.stringify(row)) as XrayRoutingRule & { __idx?: number };
                delete clone.__idx;
                draft.routing.rules.splice(row.__idx + 1, 0, clone);
              });
            }}
          >
            {tx('复制', 'Clone')}
          </Button>
          <Popconfirm
            title={tx('确认删除该路由规则？', 'Delete this routing rule?')}
            onConfirm={() => {
              mutateTemplate((draft) => {
                draft.routing?.rules?.splice(row.__idx, 1);
              });
            }}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const ruleRows = useMemo(
    () => rules.map((r, idx) => ({ ...r, __idx: idx })),
    [rules],
  );

  return (
    <>
      <Tabs
        type="card"
        items={[
        {
          key: 'basic',
          label: tx('基础分流 (RoutingBasic)', 'Basic Routing (RoutingBasic)'),
          children: (
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              <Alert
                type="info"
                showIcon
                title={tx(
                  '未命中下方任何路由规则的流量，将由第一个出站（默认出站）转发。直连 / 屏蔽规则会自动联动创建对应的 direct / blocked 出站。',
                  'Traffic matching no rule below goes through the first outbound (default outbound). Direct / block rules automatically manage direct / blocked outbounds.',
                )}
              />

              <div className="mcui-form-grid-2">
                <div className="mcui-field">
                  <Text className="mcui-field-label">
                    {tx('路由域名解析策略 (domainStrategy)', 'Routing Domain Strategy (domainStrategy)')}
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    value={domainStrategy}
                    options={ROUTING_DOMAIN_STRATEGIES.map((v) => ({
                      value: v,
                      label:
                        v === 'IPIfNonMatch'
                          ? tx(
                              'IPIfNonMatch (域名未匹配时再解析 IP 匹配)',
                              'IPIfNonMatch (resolve IP only if domain does not match)',
                            )
                          : v === 'IPOnDemand'
                            ? tx(
                                'IPOnDemand (遇到 IP 规则即触发解析)',
                                'IPOnDemand (resolve immediately when hitting IP rule)',
                              )
                            : tx(
                                'AsIs (仅按域名/目标原生匹配)',
                                'AsIs (match domain/target as-is without DNS resolution)',
                              ),
                    }))}
                    onChange={(val) => {
                      mutateTemplate((draft) => {
                        if (!draft.routing) draft.routing = { rules: [] };
                        draft.routing.domainStrategy = val;
                      });
                    }}
                  />
                </div>

                <div className="mcui-field">
                  <Text className="mcui-field-label">
                    {tx('默认出站 (outbounds[0])', 'Default Outbound (outbounds[0])')}
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    value={defaultOutboundTag}
                    options={outboundTagOptions}
                    onChange={(tag) => {
                      mutateTemplate((draft) => {
                        setDefaultOutboundTag(draft, tag);
                      });
                    }}
                  />
                </div>
              </div>

              <div className="mcui-form-section">
                <div className="mcui-form-section-title">
                  {tx('一键屏蔽规则 (自动路由到 blocked)', 'Quick Block Rules (route to blocked)')}
                </div>
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                  <Space style={{ justifyContent: 'space-between', width: '100%' }}>
                    <span>{tx('屏蔽 BitTorrent / PT 流量 (bittorrent 协议)', 'Block BitTorrent / PT Traffic (bittorrent protocol)')}</span>
                    <Switch
                      checked={torrentBlocked}
                      onChange={(checked) => {
                        mutateTemplate((draft) => {
                          const next = checked
                            ? [...new Set([...blockedProtocols, ...BITTORRENT_PROTOCOLS])]
                            : blockedProtocols.filter((p) => !BITTORRENT_PROTOCOLS.includes(p));
                          ruleSetter(draft, 'blocked', 'protocol', next);
                          syncOutbound(draft, 'blocked', blockedSettings);
                        });
                      }}
                    />
                  </Space>

                  <div>
                    <Text>{tx('屏蔽目标 IP / GeoIP', 'Block Target IP / GeoIP')}</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder={tx('选择或输入 CIDR / geoip:private / geoip:cn', 'Select or enter CIDR / geoip:private / geoip:cn')}
                      value={blockedIPs}
                      options={ipsOptions}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'blocked', 'ip', v);
                          syncOutbound(draft, 'blocked', blockedSettings);
                        });
                      }}
                    />
                  </div>

                  <div>
                    <Text>{tx('屏蔽目标域名 / GeoSite', 'Block Target Domain / GeoSite')}</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder={tx('选择或输入 geosite:category-ads-all / domain:example.com', 'Select or enter geosite:category-ads-all / domain:example.com')}
                      value={blockedDomains}
                      options={blockDomainsOptions}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'blocked', 'domain', v);
                          syncOutbound(draft, 'blocked', blockedSettings);
                        });
                      }}
                    />
                  </div>
                </Space>
              </div>

              <div className="mcui-form-section">
                <div className="mcui-form-section-title">
                  {tx('直连与指定出口分流', 'Direct & Egress Routing')}
                </div>
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                  <div>
                    <Text>{tx('直连目标 IP (路由到 direct)', 'Direct Target IPs (route to direct)')}</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder={tx('选择或输入 geoip:cn / geoip:private', 'Select or enter geoip:cn / geoip:private')}
                      value={directIPs}
                      options={ipsOptions}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'direct', 'ip', v);
                          syncOutbound(draft, 'direct', directSettings);
                        });
                      }}
                    />
                  </div>

                  <div>
                    <Text>{tx('直连目标域名 (路由到 direct)', 'Direct Target Domains (route to direct)')}</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder={tx('选择或输入 geosite:cn / geosite:apple', 'Select or enter geosite:cn / geosite:apple')}
                      value={directDomains}
                      options={domainsOptions}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'direct', 'domain', v);
                          syncOutbound(draft, 'direct', directSettings);
                        });
                      }}
                    />
                  </div>

                  <div>
                    <Text>
                      {tx('强制 IPv4 出口域名 (自动同步 IPv4 Freedom 出站)', 'Force IPv4 Egress Domains (auto-syncs IPv4 Freedom outbound)')}
                    </Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder={tx(
                        '选择或输入需要走 IPv4 出口的服务，如 geosite:openai / geosite:google',
                        'Select or enter services to route via IPv4, e.g. geosite:openai / geosite:google',
                      )}
                      value={ipv4Domains}
                      options={SERVICES_OPTIONS}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'IPv4', 'domain', v);
                          syncOutbound(draft, 'IPv4', ipv4Settings);
                        });
                      }}
                    />
                  </div>
                </Space>
              </div>
            </Space>
          ),
        },
        {
          key: 'rules',
          label: tx(`路由规则 (${rules.length})`, `Routing Rules (${rules.length})`),
          children: (
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              <Space wrap>
                <Button type="primary" icon={<PlusOutlined />} onClick={openAddRule}>
                  {tx('添加规则', 'Add Rule')}
                </Button>
                <Dropdown
                  menu={{
                    items: routingRulePresets.map((p) => ({
                      key: p.key,
                      label: p.label,
                      onClick: () => applyPreset(p.key),
                    })),
                  }}
                >
                  <Button icon={<PlusOutlined />}>{tx('快捷预设规则', 'Quick Presets')}</Button>
                </Dropdown>
                <Button
                  icon={<ImportOutlined />}
                  onClick={() => {
                    setImportJsonText('');
                    setImportModalOpen(true);
                  }}
                >
                  {tx('导入规则 JSON', 'Import Rules JSON')}
                </Button>
                <Button
                  icon={<CopyOutlined />}
                  onClick={() =>
                    copyToClipboard(JSON.stringify(rules, null, 2))
                      .then(() => message.success(tx('已复制全部路由规则 JSON', 'Copied all routing rules JSON')))
                      .catch((e: unknown) => message.error(e instanceof Error ? e.message : tx('复制失败', 'Copy failed')))
                  }
                >
                  {tx('复制规则 JSON', 'Copy Rules JSON')}
                </Button>
              </Space>

              <Table
                rowKey="__idx"
                size="small"
                scroll={{ x: 760 }}
                columns={ruleColumns}
                dataSource={ruleRows}
                pagination={false}
                locale={{
                  emptyText: (
                    <Empty
                      description={tx(
                        '暂无自定义路由规则，可点击添加或使用基础分流',
                        'No custom routing rules; click Add or use Basic Routing',
                      )}
                    />
                  ),
                }}
              />
            </Space>
          ),
        },
      ]}
      />
      {/* Rule Edit/Add Modal */}
      <Modal
        open={ruleModalOpen}
        title={
          editingRuleIdx === null
            ? tx('添加路由规则', 'Add Routing Rule')
            : tx(`编辑路由规则 #${editingRuleIdx + 1}`, `Edit Routing Rule #${editingRuleIdx + 1}`)
        }
        width={720}
        onCancel={() => setRuleModalOpen(false)}
        onOk={handleRuleModalOk}
        okText={tx('保存规则', 'Save Rule')}
        cancelText={tx('取消', 'Cancel')}
        destroyOnHidden
      >
        <Tabs
          activeKey={ruleTab}
          onChange={handleRuleTabChange}
          items={[
            {
              key: 'form',
              label: tx('可视化表单', 'Visual Form'),
              children: (
                <Form form={ruleForm} layout="vertical" size="middle">
                  <div className="mcui-form-grid-2">
                    <Form.Item label={tx('启用此规则 (enabled)', 'Enable Rule (enabled)')} name="enabled" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item label={tx('备注 (comment，仅面板展示不下发核心)', 'Note (comment, panel-only)')} name="comment">
                      <Input placeholder={tx('例如：屏蔽 BT / OpenAI 走日本', 'e.g. Block BT / Route OpenAI via JP')} />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item label={tx('转发目标类型', 'Target Type')} name="targetType">
                      <Radio.Group optionType="button" buttonStyle="solid">
                        <Radio.Button value="outbound">{tx('指定出站 (outboundTag)', 'Outbound (outboundTag)')}</Radio.Button>
                        <Radio.Button value="balancer">{tx('负载均衡 (balancerTag)', 'Balancer (balancerTag)')}</Radio.Button>
                      </Radio.Group>
                    </Form.Item>

                    {targetType === 'outbound' ? (
                      <Form.Item
                        label={tx('目标出站 Tag (outboundTag)', 'Target Outbound Tag (outboundTag)')}
                        name="outboundTag"
                        rules={[{ required: true, message: tx('请选择或输入目标出站 Tag', 'Please select or enter target outbound tag') }]}
                      >
                        <AutoComplete options={outboundTagOptions} placeholder="direct / blocked / proxy-out" />
                      </Form.Item>
                    ) : (
                      <Form.Item
                        label={tx('目标负载均衡 Tag (balancerTag)', 'Target Balancer Tag (balancerTag)')}
                        name="balancerTag"
                        rules={[{ required: true, message: tx('请选择目标负载均衡器', 'Please select a target balancer') }]}
                      >
                        <Select options={balancerTagOptions} placeholder={tx('选择负载均衡器', 'Select balancer')} />
                      </Form.Item>
                    )}
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item label={tx('入站 Tag (inboundTag)', 'Inbound Tag (inboundTag)')} name="inboundTag">
                      <Select
                        mode="tags"
                        options={inboundTagOptions}
                        placeholder={tx('留空则匹配所有入站', 'Leave empty to match all inbounds')}
                      />
                    </Form.Item>
                    <Form.Item label={tx('协议嗅探类型 (protocol)', 'Sniffed Protocol (protocol)')} name="protocol">
                      <Select
                        mode="tags"
                        options={['http', 'tls', 'bittorrent', 'quic'].map((v) => ({ value: v, label: v }))}
                        placeholder={tx('如 bittorrent / http / tls', 'e.g. bittorrent / http / tls')}
                      />
                    </Form.Item>
                  </div>

                  <Form.Item label={tx('域名匹配 (domain)', 'Domain Match (domain)')} name="domain">
                    <Select
                      mode="tags"
                      options={allDomainOptions}
                      placeholder={tx(
                        '例如 geosite:cn, full:example.com, regexp:.*\\.cn$',
                        'e.g. geosite:cn, full:example.com, regexp:.*\\.cn$',
                      )}
                    />
                  </Form.Item>

                  <Form.Item label={tx('目标 IP 匹配 (ip)', 'Destination IP Match (ip)')} name="ip">
                    <Select
                      mode="tags"
                      options={ipsOptions}
                      placeholder={tx('例如 geoip:private, geoip:cn, 1.1.1.1/32', 'e.g. geoip:private, geoip:cn, 1.1.1.1/32')}
                    />
                  </Form.Item>

                  <div className="mcui-form-grid-3">
                    <Form.Item label={tx('目标端口 (port)', 'Destination Port (port)')} name="port">
                      <Input placeholder="80,443,1000-2000" />
                    </Form.Item>
                    <Form.Item label={tx('传输网络 (network)', 'Network')} name="network">
                      <Select
                        options={[
                          { value: '', label: tx('全部 (TCP+UDP)', 'All (TCP+UDP)') },
                          { value: 'tcp', label: 'tcp' },
                          { value: 'udp', label: 'udp' },
                          { value: 'tcp,udp', label: 'tcp,udp' },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item label="vlessRoute" name="vlessRoute">
                      <Input placeholder={tx('可选 VLESS route port', 'Optional VLESS route port')} />
                    </Form.Item>
                    <Form.Item label={tx('源 IP (sourceIP / 逗号分隔)', 'Source IP (sourceIP, comma-separated)')} name="sourceIP">
                      <Input placeholder="10.0.0.0/8, geoip:private" />
                    </Form.Item>
                    <Form.Item label={tx('源端口 (sourcePort)', 'Source Port (sourcePort)')} name="sourcePort">
                      <Input placeholder={tx('例如 1000-65535', 'e.g. 1000-65535')} />
                    </Form.Item>
                    <Form.Item label={tx('本地端口 (localPort)', 'Local Port (localPort)')} name="localPort">
                      <Input placeholder={tx('可选', 'Optional')} />
                    </Form.Item>
                  </div>

                  <Form.Item label={tx('指定用户邮箱 (user)', 'User Emails (user)')} name="user">
                    <Select
                      mode="tags"
                      options={clientEmailOptions}
                      placeholder={tx('留空则对所有用户生效', 'Leave empty to apply to all users')}
                    />
                  </Form.Item>

                  <Form.List name="attrs">
                    {(fields, { add, remove }) => (
                      <div>
                        <Space style={{ marginBottom: 8 }}>
                          <Text strong>{tx('HTTP 头部属性匹配 (attrs)', 'HTTP Header Attributes (attrs)')}</Text>
                          <Button size="small" icon={<PlusOutlined />} onClick={() => add({ key: '', value: '' })}>
                            {tx('添加属性', 'Add Attr')}
                          </Button>
                        </Space>
                        {fields.map((field) => (
                          <div
                            key={field.key}
                            className="mcui-inline-row"
                            style={{ marginBottom: 8 }}
                          >
                            <Form.Item name={[field.name, 'key']} style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
                              <Input placeholder={tx('Header 键，如 :method 或 User-Agent', 'Header key, e.g. :method or User-Agent')} />
                            </Form.Item>
                            <Form.Item name={[field.name, 'value']} style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
                              <Input placeholder={tx('匹配值，如 GET', 'Match value, e.g. GET')} />
                            </Form.Item>
                            <Button danger size="small" onClick={() => remove(field.name)}>
                              {tx('移除', 'Remove')}
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </Form.List>
                </Form>
              ),
            },
            {
              key: 'json',
              label: tx('JSON 配置', 'JSON Config'),
              children: (
                <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                  <Space>
                    <Button
                      size="small"
                      icon={<SyncOutlined />}
                      onClick={() => handleRuleTabChange('form')}
                    >
                      {tx('同步回表单', 'Sync to Form')}
                    </Button>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() =>
                        copyToClipboard(ruleJsonText)
                          .then(() => message.success(tx('已复制规则 JSON', 'Copied rule JSON')))
                          .catch((e: unknown) => message.error(e instanceof Error ? e.message : tx('复制失败', 'Copy failed')))
                      }
                    >
                      {tx('复制 JSON', 'Copy JSON')}
                    </Button>
                  </Space>
                  <Input.TextArea
                    className="mono"
                    rows={15}
                    value={ruleJsonText}
                    onChange={(e) => setRuleJsonText(e.target.value)}
                    style={{ fontSize: 12 }}
                  />
                </Space>
              ),
            },
          ]}
        />
      </Modal>

      {/* Import Rules Modal */}
      <Modal
        open={importModalOpen}
        title={tx('导入路由规则 JSON', 'Import Routing Rules JSON')}
        width={640}
        onCancel={() => setImportModalOpen(false)}
        onOk={handleImportRulesJson}
        okText={tx('执行导入', 'Import')}
        cancelText={tx('取消', 'Cancel')}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Radio.Group
            value={importMode}
            onChange={(e) => setImportMode(e.target.value)}
            optionType="button"
          >
            <Radio.Button value="append">{tx('追加到现有规则末尾', 'Append to existing rules')}</Radio.Button>
            <Radio.Button value="replace">{tx('覆盖替换全部规则', 'Replace all rules')}</Radio.Button>
          </Radio.Group>
          <Input.TextArea
            className="mono"
            rows={12}
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            placeholder={tx(
              '粘贴 JSON 数组 [ { "type": "field", ... } ] 或 { "rules": [...] }',
              'Paste JSON array [ { "type": "field", ... } ] or { "rules": [...] }',
            )}
            style={{ fontSize: 12 }}
          />
        </Space>
      </Modal>
    </>
  );
}
