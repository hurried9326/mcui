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
import {
  BLOCK_DOMAINS_OPTIONS,
  DOMAINS_OPTIONS,
  IPS_OPTIONS,
  ROUTING_DOMAIN_STRATEGIES,
  ROUTING_RULE_PRESETS,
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

const ALL_DOMAIN_OPTIONS = dedupeOptions([DOMAINS_OPTIONS, BLOCK_DOMAINS_OPTIONS, SERVICES_OPTIONS]);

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
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [ruleTab, setRuleTab] = useState<'form' | 'json'>('form');
  const [ruleJsonText, setRuleJsonText] = useState('');
  const [ruleForm] = Form.useForm<RuleFormState>();

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [importJsonText, setImportJsonText] = useState('');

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
          throw new Error('规则 JSON 必须是对象');
        }
        ruleForm.resetFields();
        ruleForm.setFieldsValue(extractRuleForm(parsed));
      } catch (err) {
        message.error(err instanceof Error ? err.message : '规则 JSON 格式错误');
        return;
      }
    }
    setRuleTab(next);
  };

  const saveRule = (nextRule: XrayRoutingRule) => {
    const err = validateRoutingRule(nextRule);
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
    message.success(editingRuleIdx === null ? '已添加路由规则' : '已更新路由规则');
  };

  const handleRuleModalOk = async () => {
    if (ruleTab === 'json') {
      try {
        const parsed = JSON.parse(ruleJsonText) as XrayRoutingRule;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('规则 JSON 必须是对象');
        }
        saveRule({ type: 'field', ...parsed });
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'JSON 解析失败');
      }
      return;
    }
    const vals = await ruleForm.validateFields();
    saveRule(buildRuleFromForm(vals));
  };

  const applyPreset = (presetKey: string) => {
    const preset = ROUTING_RULE_PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    mutateTemplate((draft) => {
      if (!draft.routing) draft.routing = { rules: [] };
      if (!Array.isArray(draft.routing.rules)) draft.routing.rules = [];
      const cloned = JSON.parse(JSON.stringify(preset.rule)) as XrayRoutingRule;
      draft.routing.rules.push(cloned);
      if (cloned.outboundTag === 'direct') syncOutbound(draft, 'direct', directSettings);
      if (cloned.outboundTag === 'blocked') syncOutbound(draft, 'blocked', blockedSettings);
    });
    message.success(`已追加预设规则：${preset.label}`);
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
        throw new Error('请输入规则 JSON 数组，或包含 rules 数组的对象');
      }
      for (let i = 0; i < list.length; i += 1) {
        const err = validateRoutingRule(list[i]);
        if (err) throw new Error(`第 ${i + 1} 条规则无效：${err}`);
      }
      mutateTemplate((draft) => {
        if (!draft.routing) draft.routing = { rules: [] };
        const normalized = list.map((r) => ({ type: 'field', enabled: r.enabled !== false, ...r }));
        draft.routing.rules =
          importMode === 'replace' ? normalized : [...(draft.routing.rules || []), ...normalized];
      });
      setImportModalOpen(false);
      setImportJsonText('');
      message.success(`已${importMode === 'replace' ? '覆盖' : '追加'}导入 ${list.length} 条规则`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '规则 JSON 导入失败');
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
      title: '启用',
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
      title: '顺序',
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
      title: '目标出站 / 均衡器',
      width: 170,
      render: (_, row) => {
        if (row.balancerTag) {
          return <Tag color="purple">均衡: {row.balancerTag}</Tag>;
        }
        const tag = row.outboundTag || '-';
        const color = tag === 'blocked' ? 'red' : tag === 'direct' ? 'green' : 'blue';
        return <Tag color={color}>{tag}</Tag>;
      },
    },
    {
      title: '匹配条件与备注',
      render: (_, row) => (
        <Space orientation="vertical" size={2}>
          <Space size={6} wrap>
            {row.enabled === false && <Tag color="default">已禁用</Tag>}
            {row.comment && <Tag color="cyan">{row.comment}</Tag>}
          </Space>
          <Text style={{ fontSize: 13 }} type={row.enabled === false ? 'secondary' : undefined}>
            {summarizeRoutingRule(row)}
          </Text>
        </Space>
      ),
    },
    {
      title: '操作',
      width: 155,
      render: (_, row) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditRule(row.__idx)}>
            编辑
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
            复制
          </Button>
          <Popconfirm
            title="确认删除该路由规则？"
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
          label: '基础分流 (RoutingBasic)',
          children: (
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              <Alert
                type="info"
                showIcon
                title="未命中下方任何路由规则的流量，将由第一个出站（默认出站）转发。直连 / 屏蔽规则会自动联动创建对应的 direct / blocked 出站。"
              />

              <div className="mcui-form-grid-2">
                <div className="mcui-field">
                  <Text className="mcui-field-label">路由域名解析策略 (domainStrategy)</Text>
                  <Select
                    style={{ width: '100%' }}
                    value={domainStrategy}
                    options={ROUTING_DOMAIN_STRATEGIES.map((v) => ({
                      value: v,
                      label:
                        v === 'IPIfNonMatch'
                          ? 'IPIfNonMatch (域名未匹配时再解析 IP 匹配)'
                          : v === 'IPOnDemand'
                            ? 'IPOnDemand (遇到 IP 规则即触发解析)'
                            : 'AsIs (仅按域名/目标原生匹配)',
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
                  <Text className="mcui-field-label">默认出站 (outbounds[0])</Text>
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
                <div className="mcui-form-section-title">一键屏蔽规则 (自动路由到 blocked)</div>
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                  <Space style={{ justifyContent: 'space-between', width: '100%' }}>
                    <span>屏蔽 BitTorrent / PT 流量 (bittorrent 协议)</span>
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
                    <Text>屏蔽目标 IP / GeoIP</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder="选择或输入 CIDR / geoip:private / geoip:cn"
                      value={blockedIPs}
                      options={IPS_OPTIONS}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'blocked', 'ip', v);
                          syncOutbound(draft, 'blocked', blockedSettings);
                        });
                      }}
                    />
                  </div>

                  <div>
                    <Text>屏蔽目标域名 / GeoSite</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder="选择或输入 geosite:category-ads-all / domain:example.com"
                      value={blockedDomains}
                      options={BLOCK_DOMAINS_OPTIONS}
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
                <div className="mcui-form-section-title">直连与指定出口分流</div>
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                  <div>
                    <Text>直连目标 IP (路由到 direct)</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder="选择或输入 geoip:cn / geoip:private"
                      value={directIPs}
                      options={IPS_OPTIONS}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'direct', 'ip', v);
                          syncOutbound(draft, 'direct', directSettings);
                        });
                      }}
                    />
                  </div>

                  <div>
                    <Text>直连目标域名 (路由到 direct)</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder="选择或输入 geosite:cn / geosite:apple"
                      value={directDomains}
                      options={DOMAINS_OPTIONS}
                      onChange={(v) => {
                        mutateTemplate((draft) => {
                          ruleSetter(draft, 'direct', 'domain', v);
                          syncOutbound(draft, 'direct', directSettings);
                        });
                      }}
                    />
                  </div>

                  <div>
                    <Text>强制 IPv4 出口域名 (自动同步 IPv4 Freedom 出站)</Text>
                    <Select
                      mode="tags"
                      style={{ width: '100%', marginTop: 4 }}
                      placeholder="选择或输入需要走 IPv4 出口的服务，如 geosite:openai / geosite:google"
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
          label: `路由规则 (${rules.length})`,
          children: (
            <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
              <Space wrap>
                <Button type="primary" icon={<PlusOutlined />} onClick={openAddRule}>
                  添加规则
                </Button>
                <Dropdown
                  menu={{
                    items: ROUTING_RULE_PRESETS.map((p) => ({
                      key: p.key,
                      label: p.label,
                      onClick: () => applyPreset(p.key),
                    })),
                  }}
                >
                  <Button icon={<PlusOutlined />}>快捷预设规则</Button>
                </Dropdown>
                <Button
                  icon={<ImportOutlined />}
                  onClick={() => {
                    setImportJsonText('');
                    setImportModalOpen(true);
                  }}
                >
                  导入规则 JSON
                </Button>
                <Button
                  icon={<CopyOutlined />}
                  onClick={() =>
                    copyToClipboard(JSON.stringify(rules, null, 2)).then(() =>
                      message.success('已复制全部路由规则 JSON'),
                    )
                  }
                >
                  复制规则 JSON
                </Button>
              </Space>

              <Table
                rowKey="__idx"
                size="small"
                scroll={{ x: 760 }}
                columns={ruleColumns}
                dataSource={ruleRows}
                pagination={false}
                locale={{ emptyText: <Empty description="暂无自定义路由规则，可点击添加或使用基础分流" /> }}
              />
            </Space>
          ),
        },
      ]}
      />
      {/* Rule Edit/Add Modal */}
      <Modal
        open={ruleModalOpen}
        title={editingRuleIdx === null ? '添加路由规则' : `编辑路由规则 #${editingRuleIdx + 1}`}
        width={720}
        onCancel={() => setRuleModalOpen(false)}
        onOk={handleRuleModalOk}
        okText="保存规则"
        cancelText="取消"
        destroyOnHidden
      >
        <Tabs
          activeKey={ruleTab}
          onChange={handleRuleTabChange}
          items={[
            {
              key: 'form',
              label: '可视化表单',
              children: (
                <Form form={ruleForm} layout="vertical" size="middle">
                  <div className="mcui-form-grid-2">
                    <Form.Item label="启用此规则 (enabled)" name="enabled" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item label="备注 (comment，仅面板展示不下发核心)" name="comment">
                      <Input placeholder="例如：屏蔽 BT / OpenAI 走日本" />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item label="转发目标类型" name="targetType">
                      <Radio.Group optionType="button" buttonStyle="solid">
                        <Radio.Button value="outbound">指定出站 (outboundTag)</Radio.Button>
                        <Radio.Button value="balancer">负载均衡 (balancerTag)</Radio.Button>
                      </Radio.Group>
                    </Form.Item>

                    {targetType === 'outbound' ? (
                      <Form.Item
                        label="目标出站 Tag (outboundTag)"
                        name="outboundTag"
                        rules={[{ required: true, message: '请选择或输入目标出站 Tag' }]}
                      >
                        <AutoComplete options={outboundTagOptions} placeholder="direct / blocked / proxy-out" />
                      </Form.Item>
                    ) : (
                      <Form.Item
                        label="目标负载均衡 Tag (balancerTag)"
                        name="balancerTag"
                        rules={[{ required: true, message: '请选择目标负载均衡器' }]}
                      >
                        <Select options={balancerTagOptions} placeholder="选择负载均衡器" />
                      </Form.Item>
                    )}
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item label="入站 Tag (inboundTag)" name="inboundTag">
                      <Select
                        mode="tags"
                        options={inboundTagOptions}
                        placeholder="留空则匹配所有入站"
                      />
                    </Form.Item>
                    <Form.Item label="协议嗅探类型 (protocol)" name="protocol">
                      <Select
                        mode="tags"
                        options={['http', 'tls', 'bittorrent', 'quic'].map((v) => ({ value: v, label: v }))}
                        placeholder="如 bittorrent / http / tls"
                      />
                    </Form.Item>
                  </div>

                  <Form.Item label="域名匹配 (domain)" name="domain">
                    <Select
                      mode="tags"
                      options={ALL_DOMAIN_OPTIONS}
                      placeholder="例如 geosite:cn, full:example.com, regexp:.*\\.cn$"
                    />
                  </Form.Item>

                  <Form.Item label="目标 IP 匹配 (ip)" name="ip">
                    <Select
                      mode="tags"
                      options={IPS_OPTIONS}
                      placeholder="例如 geoip:private, geoip:cn, 1.1.1.1/32"
                    />
                  </Form.Item>

                  <div className="mcui-form-grid-3">
                    <Form.Item label="目标端口 (port)" name="port">
                      <Input placeholder="80,443,1000-2000" />
                    </Form.Item>
                    <Form.Item label="传输网络 (network)" name="network">
                      <Select
                        options={[
                          { value: '', label: '全部 (TCP+UDP)' },
                          { value: 'tcp', label: 'tcp' },
                          { value: 'udp', label: 'udp' },
                          { value: 'tcp,udp', label: 'tcp,udp' },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item label="vlessRoute" name="vlessRoute">
                      <Input placeholder="可选 VLESS route port" />
                    </Form.Item>
                    <Form.Item label="源 IP (sourceIP / 逗号分隔)" name="sourceIP">
                      <Input placeholder="10.0.0.0/8, geoip:private" />
                    </Form.Item>
                    <Form.Item label="源端口 (sourcePort)" name="sourcePort">
                      <Input placeholder="例如 1000-65535" />
                    </Form.Item>
                    <Form.Item label="本地端口 (localPort)" name="localPort">
                      <Input placeholder="可选" />
                    </Form.Item>
                  </div>

                  <Form.Item label="指定用户邮箱 (user)" name="user">
                    <Select
                      mode="tags"
                      options={clientEmailOptions}
                      placeholder="留空则对所有用户生效"
                    />
                  </Form.Item>

                  <Form.List name="attrs">
                    {(fields, { add, remove }) => (
                      <div>
                        <Space style={{ marginBottom: 8 }}>
                          <Text strong>HTTP 头部属性匹配 (attrs)</Text>
                          <Button size="small" icon={<PlusOutlined />} onClick={() => add({ key: '', value: '' })}>
                            添加属性
                          </Button>
                        </Space>
                        {fields.map((field) => (
                          <div
                            key={field.key}
                            className="mcui-inline-row"
                            style={{ marginBottom: 8 }}
                          >
                            <Form.Item name={[field.name, 'key']} style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
                              <Input placeholder="Header 键，如 :method 或 User-Agent" />
                            </Form.Item>
                            <Form.Item name={[field.name, 'value']} style={{ flex: 1, minWidth: 180, marginBottom: 0 }}>
                              <Input placeholder="匹配值，如 GET" />
                            </Form.Item>
                            <Button danger size="small" onClick={() => remove(field.name)}>
                              移除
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
              label: 'JSON 配置',
              children: (
                <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                  <Space>
                    <Button
                      size="small"
                      icon={<SyncOutlined />}
                      onClick={() => handleRuleTabChange('form')}
                    >
                      同步回表单
                    </Button>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => copyToClipboard(ruleJsonText).then(() => message.success('已复制规则 JSON'))}
                    >
                      复制 JSON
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
        title="导入路由规则 JSON"
        width={640}
        onCancel={() => setImportModalOpen(false)}
        onOk={handleImportRulesJson}
        okText="执行导入"
        cancelText="取消"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Radio.Group
            value={importMode}
            onChange={(e) => setImportMode(e.target.value)}
            optionType="button"
          >
            <Radio.Button value="append">追加到现有规则末尾</Radio.Button>
            <Radio.Button value="replace">覆盖替换全部规则</Radio.Button>
          </Radio.Group>
          <Input.TextArea
            className="mono"
            rows={12}
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            placeholder='粘贴 JSON 数组 [ { "type": "field", ... } ] 或 { "rules": [...] }'
            style={{ fontSize: 12 }}
          />
        </Space>
      </Modal>
    </>
  );
}
