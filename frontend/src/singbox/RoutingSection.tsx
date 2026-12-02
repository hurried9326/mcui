import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ImportOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Divider,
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
import { useEffect, useState } from 'react';
import { copyToClipboard } from '../api';
import {
  SINGBOX_RULE_ACTIONS,
  SINGBOX_RULE_PRESETS,
  SINGBOX_SRS_PRESETS,
} from './constants';
import {
  getAllTargetTags,
  makeUniqueTag,
  parseCommaOrLineList,
  summarizeRouteRule,
} from './templateHelpers';
import type { SingboxRouteRule, SingboxRuleSet, SingboxTemplateState } from './types';

const { Text } = Typography;

export interface SingboxRoutingSectionProps {
  template: SingboxTemplateState;
  mutateTemplate: (mutator: (draft: SingboxTemplateState) => void) => void;
  inboundTagOptions: { label: string; value: string }[];
  clientEmailOptions: { label: string; value: string }[];
}

interface RuleFormValues {
  action: string;
  outbound?: string;
  inbound?: string[];
  auth_user?: string[];
  protocol?: string[];
  network?: string[];
  rule_set?: string[];
  domain?: string;
  domain_suffix?: string;
  domain_keyword?: string;
  ip_cidr?: string;
  source_ip_cidr?: string;
  ip_is_private?: boolean;
  port?: string;
  port_range?: string;
  invert?: boolean;
}

interface RuleSetFormValues {
  tag: string;
  type: 'remote' | 'local';
  format: 'binary' | 'source';
  url?: string;
  path?: string;
  download_detour?: string;
  update_interval?: string;
}

function extractRuleForm(rule?: SingboxRouteRule | null): RuleFormValues {
  if (!rule) {
    return {
      action: 'route',
      outbound: 'direct',
      inbound: [],
      auth_user: [],
      protocol: [],
      network: [],
      rule_set: [],
    };
  }
  return {
    action: rule.action || 'route',
    outbound: rule.outbound,
    inbound: Array.isArray(rule.inbound) ? rule.inbound : rule.inbound ? [rule.inbound] : [],
    auth_user: Array.isArray(rule.auth_user) ? rule.auth_user : [],
    protocol: Array.isArray(rule.protocol) ? rule.protocol : rule.protocol ? [rule.protocol] : [],
    network: Array.isArray(rule.network) ? rule.network : rule.network ? [rule.network] : [],
    rule_set: Array.isArray(rule.rule_set) ? rule.rule_set : rule.rule_set ? [rule.rule_set] : [],
    domain: Array.isArray(rule.domain) ? rule.domain.join('\n') : '',
    domain_suffix: Array.isArray(rule.domain_suffix) ? rule.domain_suffix.join('\n') : '',
    domain_keyword: Array.isArray(rule.domain_keyword) ? rule.domain_keyword.join('\n') : '',
    ip_cidr: Array.isArray(rule.ip_cidr) ? rule.ip_cidr.join('\n') : '',
    source_ip_cidr: Array.isArray(rule.source_ip_cidr) ? rule.source_ip_cidr.join('\n') : '',
    ip_is_private: Boolean(rule.ip_is_private),
    port: Array.isArray(rule.port) ? rule.port.join(', ') : '',
    port_range: Array.isArray(rule.port_range) ? rule.port_range.join(', ') : '',
    invert: Boolean(rule.invert),
  };
}

function buildRuleFromForm(vals: RuleFormValues, base?: SingboxRouteRule | null): SingboxRouteRule {
  const next: SingboxRouteRule = {
    ...(base ? JSON.parse(JSON.stringify(base)) : {}),
    action: vals.action || 'route',
  };
  if (next.action === 'route') {
    if (vals.outbound) next.outbound = vals.outbound;
  } else {
    delete next.outbound;
  }

  const arrayFields: [keyof RuleFormValues, keyof SingboxRouteRule][] = [
    ['inbound', 'inbound'],
    ['auth_user', 'auth_user'],
    ['protocol', 'protocol'],
    ['network', 'network'],
    ['rule_set', 'rule_set'],
  ];
  for (const [fKey, rKey] of arrayFields) {
    const arr = vals[fKey] as string[] | undefined;
    if (arr && arr.length > 0) next[rKey] = arr;
    else delete next[rKey];
  }

  const textListFields: [keyof RuleFormValues, keyof SingboxRouteRule][] = [
    ['domain', 'domain'],
    ['domain_suffix', 'domain_suffix'],
    ['domain_keyword', 'domain_keyword'],
    ['ip_cidr', 'ip_cidr'],
    ['source_ip_cidr', 'source_ip_cidr'],
    ['port_range', 'port_range'],
  ];
  for (const [fKey, rKey] of textListFields) {
    const list = parseCommaOrLineList(vals[fKey] as string | undefined);
    if (list.length > 0) next[rKey] = list;
    else delete next[rKey];
  }

  const portList = parseCommaOrLineList(vals.port)
    .map((p) => Number(p))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
  if (portList.length > 0) next.port = portList;
  else delete next.port;

  if (vals.ip_is_private) next.ip_is_private = true;
  else delete next.ip_is_private;

  if (vals.invert) next.invert = true;
  else delete next.invert;

  return next;
}

export default function SingboxRoutingSection({
  template,
  mutateTemplate,
  inboundTagOptions,
  clientEmailOptions,
}: SingboxRoutingSectionProps) {
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [ruleTab, setRuleTab] = useState<'form' | 'json'>('form');
  const [ruleJsonText, setRuleJsonText] = useState('');
  const [ruleForm] = Form.useForm<RuleFormValues>();

  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [importText, setImportText] = useState('');

  const [rsModalOpen, setRsModalOpen] = useState(false);
  const [editingRsIdx, setEditingRsIdx] = useState<number | null>(null);
  const [rsForm] = Form.useForm<RuleSetFormValues>();

  const action = Form.useWatch('action', ruleForm) || 'route';
  const rsType = Form.useWatch('type', rsForm) || 'remote';

  const rules = template.route.rules || [];
  const ruleSets = template.ruleSet || [];
  const targetTags = getAllTargetTags(template);

  useEffect(() => {
    if (!ruleModalOpen) return;
    setRuleTab('form');
    const rule = editingRuleIdx !== null ? rules[editingRuleIdx] : null;
    const extracted = extractRuleForm(rule);
    ruleForm.resetFields();
    ruleForm.setFieldsValue(extracted);
    setRuleJsonText(JSON.stringify(rule ?? buildRuleFromForm(extracted), null, 2));
  }, [ruleModalOpen, editingRuleIdx, rules, ruleForm]);

  useEffect(() => {
    if (!rsModalOpen) return;
    const rs = editingRsIdx !== null ? ruleSets[editingRsIdx] : null;
    rsForm.resetFields();
    rsForm.setFieldsValue(
      rs
        ? {
            tag: rs.tag,
            type: rs.type || 'remote',
            format: rs.format || 'binary',
            url: rs.url,
            path: rs.path,
            download_detour: rs.download_detour,
            update_interval: rs.update_interval,
          }
        : {
            tag: `ruleset-${ruleSets.length + 1}`,
            type: 'remote',
            format: 'binary',
            update_interval: '1d',
          },
    );
  }, [rsModalOpen, editingRsIdx, ruleSets, rsForm]);

  const handleRuleTabChange = (next: string) => {
    if (next === 'json') {
      const current = buildRuleFromForm(
        ruleForm.getFieldsValue(true),
        editingRuleIdx !== null ? rules[editingRuleIdx] : null,
      );
      setRuleJsonText(JSON.stringify(current, null, 2));
      setRuleTab('json');
      return;
    }
    try {
      const parsed = JSON.parse(ruleJsonText) as SingboxRouteRule;
      ruleForm.setFieldsValue(extractRuleForm(parsed));
      setRuleTab('form');
    } catch {
      message.error('JSON 语法有误，无法切回表单');
    }
  };

  const handleSaveRule = async () => {
    let built: SingboxRouteRule;
    if (ruleTab === 'json') {
      try {
        built = JSON.parse(ruleJsonText) as SingboxRouteRule;
      } catch {
        message.error('规则 JSON 语法有误');
        return;
      }
    } else {
      const vals = await ruleForm.validateFields();
      built = buildRuleFromForm(vals, editingRuleIdx !== null ? rules[editingRuleIdx] : null);
    }
    mutateTemplate((draft) => {
      if (!draft.route.rules) draft.route.rules = [];
      if (editingRuleIdx === null) draft.route.rules.push(built);
      else draft.route.rules[editingRuleIdx] = built;
    });
    setRuleModalOpen(false);
    message.success(editingRuleIdx === null ? '已添加路由规则' : '已更新路由规则');
  };

  const handleApplyPreset = (presetKey: string) => {
    const preset = SINGBOX_RULE_PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    mutateTemplate((draft) => {
      if (!draft.route.rules) draft.route.rules = [];
      draft.route.rules.push(JSON.parse(JSON.stringify(preset.rule)));
      if (preset.requiredRuleSet && !draft.ruleSet.some((r) => r.tag === preset.requiredRuleSet!.tag)) {
        draft.ruleSet.push(JSON.parse(JSON.stringify(preset.requiredRuleSet)));
      }
      if (presetKey === 'direct-cn' && !draft.ruleSet.some((r) => r.tag === 'geoip-cn')) {
        const geoipPreset = SINGBOX_SRS_PRESETS.find((p) => p.ruleSet.tag === 'geoip-cn');
        if (geoipPreset) draft.ruleSet.push(JSON.parse(JSON.stringify(geoipPreset.ruleSet)));
      }
    });
    message.success(`已插入预设规则：${preset.label}`);
  };

  const handleImportRules = () => {
    try {
      const parsed = JSON.parse(importText);
      const list: SingboxRouteRule[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? [parsed as SingboxRouteRule]
          : [];
      if (list.length === 0) throw new Error('请输入路由规则 JSON 对象或数组');
      mutateTemplate((draft) => {
        if (importMode === 'replace') draft.route.rules = list;
        else draft.route.rules = [...(draft.route.rules || []), ...list];
      });
      setImportOpen(false);
      setImportText('');
      message.success(`已${importMode === 'replace' ? '替换' : '追加'} ${list.length} 条规则`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'JSON 解析失败');
    }
  };

  const handleSaveRuleSet = async () => {
    const vals = await rsForm.validateFields();
    const tag = vals.tag.trim();
    const originalTag = editingRsIdx !== null ? ruleSets[editingRsIdx]?.tag : undefined;
    if (tag !== originalTag && ruleSets.some((r) => r.tag === tag)) {
      message.error(`规则集标签 "${tag}" 已存在`);
      return;
    }
    const next: SingboxRuleSet = {
      tag,
      type: vals.type,
      format: vals.format,
      ...(vals.type === 'remote' ? { url: vals.url?.trim() || '' } : { path: vals.path?.trim() || '' }),
      ...(vals.type === 'remote' && vals.download_detour ? { download_detour: vals.download_detour } : {}),
      ...(vals.type === 'remote' && vals.update_interval?.trim()
        ? { update_interval: vals.update_interval.trim() }
        : {}),
    };
    mutateTemplate((draft) => {
      if (editingRsIdx === null) draft.ruleSet.push(next);
      else {
        draft.ruleSet[editingRsIdx] = next;
        if (originalTag && originalTag !== tag) {
          for (const rule of draft.route.rules || []) {
            if (Array.isArray(rule.rule_set)) {
              rule.rule_set = rule.rule_set.map((t) => (t === originalTag ? tag : t));
            }
          }
        }
      }
    });
    setRsModalOpen(false);
    message.success(editingRsIdx === null ? `已添加规则集 ${tag}` : `已更新规则集 ${tag}`);
  };

  const ruleColumns: ColumnsType<SingboxRouteRule & { __idx: number }> = [
    {
      title: '顺序',
      width: 110,
      render: (_, row) => (
        <Space size={2}>
          <Text type="secondary">#{row.__idx + 1}</Text>
          <Button
            type="text"
            size="small"
            icon={<ArrowUpOutlined />}
            disabled={row.__idx === 0}
            onClick={() =>
              mutateTemplate((draft) => {
                const arr = draft.route.rules || [];
                const [moved] = arr.splice(row.__idx, 1);
                arr.splice(row.__idx - 1, 0, moved);
              })
            }
          />
          <Button
            type="text"
            size="small"
            icon={<ArrowDownOutlined />}
            disabled={row.__idx === rules.length - 1}
            onClick={() =>
              mutateTemplate((draft) => {
                const arr = draft.route.rules || [];
                const [moved] = arr.splice(row.__idx, 1);
                arr.splice(row.__idx + 1, 0, moved);
              })
            }
          />
        </Space>
      ),
    },
    {
      title: '匹配条件',
      render: (_, row) => <Text style={{ fontSize: 12.5 }}>{summarizeRouteRule(row)}</Text>,
    },
    {
      title: '动作 / 目标',
      width: 190,
      render: (_, row) => {
        const act = row.action || 'route';
        const color =
          act === 'reject' ? 'red' : act === 'sniff' || act === 'hijack-dns' ? 'purple' : 'blue';
        return (
          <Space size={4} wrap>
            <Tag color={color}>{act}</Tag>
            {row.outbound && (
              <Tag color="geekblue" className="mono">
                {row.outbound}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: '操作',
      width: 150,
      render: (_, row) => (
        <Space size={2}>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setEditingRuleIdx(row.__idx);
              setRuleModalOpen(true);
            }}
          >
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            onClick={() =>
              mutateTemplate((draft) => {
                const arr = draft.route.rules || [];
                const clone = JSON.parse(JSON.stringify(row));
                delete clone.__idx;
                arr.splice(row.__idx + 1, 0, clone);
              })
            }
          >
            复制
          </Button>
          <Popconfirm
            title="确认删除此路由规则？"
            onConfirm={() =>
              mutateTemplate((draft) => {
                draft.route.rules = (draft.route.rules || []).filter((_, i) => i !== row.__idx);
              })
            }
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const ruleSetColumns: ColumnsType<SingboxRuleSet & { __idx: number }> = [
    {
      title: '标签 (tag)',
      dataIndex: 'tag',
      width: 200,
      render: (tag) => <Text strong className="mono">{tag}</Text>,
    },
    {
      title: '类型 / 格式',
      width: 150,
      render: (_, row) => (
        <Space size={4}>
          <Tag color={row.type === 'remote' ? 'blue' : 'green'}>{row.type}</Tag>
          <Tag>{row.format || 'binary'}</Tag>
        </Space>
      ),
    },
    {
      title: '地址 / 路径',
      render: (_, row) => (
        <Text className="mono" style={{ fontSize: 12 }} ellipsis={{ tooltip: row.url || row.path }}>
          {row.url || row.path || '-'}
        </Text>
      ),
    },
    {
      title: '下载出站',
      width: 120,
      render: (_, row) => (row.download_detour ? <Tag>{row.download_detour}</Tag> : <Text type="secondary">默认</Text>),
    },
    {
      title: '操作',
      width: 120,
      render: (_, row) => (
        <Space size={4}>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setEditingRsIdx(row.__idx);
              setRsModalOpen(true);
            }}
          >
            编辑
          </Button>
          <Popconfirm
            title={`确认删除规则集 "${row.tag}"？`}
            onConfirm={() =>
              mutateTemplate((draft) => {
                draft.ruleSet.splice(row.__idx, 1);
              })
            }
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <div className="mcui-sub-card">
        <Space wrap size="middle" style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap>
            <Text strong>默认出站 (route.final)：</Text>
            <Select
              allowClear
              style={{ minWidth: 200 }}
              placeholder="选择默认出站"
              value={template.route.final}
              options={targetTags.map((t) => ({ value: t, label: t }))}
              onChange={(v) =>
                mutateTemplate((draft) => {
                  if (v) draft.route.final = v;
                  else delete draft.route.final;
                })
              }
            />
            <Space size={6}>
              <Text type="secondary">自动探测接口：</Text>
              <Switch
                size="small"
                checked={Boolean(template.route.auto_detect_interface)}
                onChange={(checked) =>
                  mutateTemplate((draft) => {
                    if (checked) draft.route.auto_detect_interface = true;
                    else delete draft.route.auto_detect_interface;
                  })
                }
              />
            </Space>
          </Space>

          <Space wrap>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setEditingRuleIdx(null);
                setRuleModalOpen(true);
              }}
            >
              添加规则
            </Button>
            <Dropdown
              menu={{
                items: SINGBOX_RULE_PRESETS.map((p) => ({ key: p.key, label: p.label })),
                onClick: ({ key }) => handleApplyPreset(key),
              }}
            >
              <Button>插入常用分流预设</Button>
            </Dropdown>
            <Button
              icon={<ImportOutlined />}
              onClick={() => {
                setImportText('');
                setImportOpen(true);
              }}
            >
              导入规则 JSON
            </Button>
            <Button
              icon={<CopyOutlined />}
              onClick={() =>
                copyToClipboard(JSON.stringify(rules, null, 2)).then(() =>
                  message.success('已复制路由规则 JSON'),
                )
              }
            >
              复制规则
            </Button>
          </Space>
        </Space>
      </div>

      <Table
        rowKey="__idx"
        size="small"
        scroll={{ x: 760 }}
        pagination={false}
        columns={ruleColumns}
        dataSource={rules.map((r, idx) => ({ ...r, __idx: idx }))}
        locale={{ emptyText: <Empty description="暂无路由规则，将全部走默认出站" /> }}
      />

      <Divider style={{ margin: '12px 0' }} />

      <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
        <div>
          <Text strong>SRS 规则集管理 (route.rule_set)</Text>
          <div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              配置远程或本地 .srs 规则集后，即可在上方路由规则的「规则集」下拉框中直接引用。
            </Text>
          </div>
        </div>
        <Space wrap>
          <Button
            icon={<PlusOutlined />}
            onClick={() => {
              setEditingRsIdx(null);
              setRsModalOpen(true);
            }}
          >
            添加规则集
          </Button>
          <Dropdown
            menu={{
              items: SINGBOX_SRS_PRESETS.map((p, i) => ({ key: String(i), label: p.label })),
              onClick: ({ key }) => {
                const preset = SINGBOX_SRS_PRESETS[Number(key)];
                if (!preset) return;
                mutateTemplate((draft) => {
                  if (draft.ruleSet.some((r) => r.tag === preset.ruleSet.tag)) {
                    const cloned = JSON.parse(JSON.stringify(preset.ruleSet));
                    cloned.tag = makeUniqueTag(cloned.tag, draft.ruleSet.map((r) => r.tag));
                    draft.ruleSet.push(cloned);
                  } else {
                    draft.ruleSet.push(JSON.parse(JSON.stringify(preset.ruleSet)));
                  }
                });
                message.success(`已添加规则集预设：${preset.ruleSet.tag}`);
              },
            }}
          >
            <Button>快速添加常用 SRS</Button>
          </Dropdown>
        </Space>
      </Space>

      <Table
        rowKey="__idx"
        size="small"
        scroll={{ x: 720 }}
        pagination={false}
        columns={ruleSetColumns}
        dataSource={ruleSets.map((rs, idx) => ({ ...rs, __idx: idx }))}
        locale={{ emptyText: <Empty description="暂无 SRS 规则集" /> }}
      />

      {/* Rule Modal */}
      <Modal
        open={ruleModalOpen}
        title={editingRuleIdx === null ? '添加路由规则' : `编辑路由规则 #${editingRuleIdx + 1}`}
        width={720}
        onCancel={() => setRuleModalOpen(false)}
        onOk={() => void handleSaveRule()}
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
                <Form form={ruleForm} layout="vertical" size="small">
                  <div className="mcui-form-grid-2">
                    <Form.Item name="action" label="匹配动作 (action)" rules={[{ required: true }]}>
                      <Select options={SINGBOX_RULE_ACTIONS} />
                    </Form.Item>
                    {action === 'route' && (
                      <Form.Item
                        name="outbound"
                        label="目标出站 (outbound)"
                        rules={[{ required: true, message: '请选择目标出站' }]}
                      >
                        <Select options={targetTags.map((t) => ({ value: t, label: t }))} />
                      </Form.Item>
                    )}
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="inbound" label="来源入站标签 (inbound)">
                      <Select mode="tags" allowClear placeholder="留空匹配所有入站" options={inboundTagOptions} />
                    </Form.Item>
                    <Form.Item name="auth_user" label="认证用户 (auth_user)">
                      <Select mode="tags" allowClear placeholder="按客户邮箱分流" options={clientEmailOptions} />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="protocol" label="嗅探协议 (protocol)">
                      <Select
                        mode="tags"
                        allowClear
                        options={['http', 'tls', 'quic', 'dns', 'bittorrent'].map((v) => ({ value: v, label: v }))}
                      />
                    </Form.Item>
                    <Form.Item name="network" label="传输网络 (network)">
                      <Select
                        mode="multiple"
                        allowClear
                        options={[
                          { value: 'tcp', label: 'TCP' },
                          { value: 'udp', label: 'UDP' },
                        ]}
                      />
                    </Form.Item>
                  </div>

                  <Form.Item name="rule_set" label="匹配规则集 (rule_set)">
                    <Select
                      mode="multiple"
                      allowClear
                      placeholder="选择已配置的 SRS 规则集"
                      options={ruleSets.map((rs) => ({ value: rs.tag, label: rs.tag }))}
                    />
                  </Form.Item>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="domain" label="精确域名 (domain，每行或逗号分隔)">
                      <Input.TextArea rows={3} placeholder="example.com" />
                    </Form.Item>
                    <Form.Item name="domain_suffix" label="域名后缀 (domain_suffix)">
                      <Input.TextArea rows={3} placeholder="cn&#10;google.com" />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="ip_cidr" label="目标 IP / CIDR (ip_cidr)">
                      <Input.TextArea rows={3} placeholder="10.0.0.0/8&#10;1.1.1.1/32" />
                    </Form.Item>
                    <Form.Item name="source_ip_cidr" label="源 IP / CIDR (source_ip_cidr)">
                      <Input.TextArea rows={3} placeholder="192.168.1.0/24" />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="port" label="目标端口 (逗号分隔，如 80, 443)">
                      <Input placeholder="80, 443" />
                    </Form.Item>
                    <Form.Item name="port_range" label="目标端口段 (如 1000:2000)">
                      <Input placeholder="1000:2000" />
                    </Form.Item>
                  </div>

                  <Space size={24}>
                    <Form.Item name="ip_is_private" label="匹配私有 IP (ip_is_private)" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name="invert" label="反转匹配结果 (invert)" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </Space>
                </Form>
              ),
            },
            {
              key: 'json',
              label: '原始 JSON',
              children: (
                <Input.TextArea
                  className="mono"
                  rows={16}
                  value={ruleJsonText}
                  onChange={(e) => setRuleJsonText(e.target.value)}
                  spellCheck={false}
                  style={{ fontSize: 12 }}
                />
              ),
            },
          ]}
        />
      </Modal>

      {/* Rule JSON Import Modal */}
      <Modal
        open={importOpen}
        title="导入路由规则 JSON"
        width={620}
        onCancel={() => setImportOpen(false)}
        onOk={handleImportRules}
        okText="执行导入"
        cancelText="取消"
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Radio.Group value={importMode} onChange={(e) => setImportMode(e.target.value)} optionType="button">
            <Radio.Button value="append">追加到现有规则</Radio.Button>
            <Radio.Button value="replace">替换全部规则</Radio.Button>
          </Radio.Group>
          <Input.TextArea
            className="mono"
            rows={12}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder='粘贴单条规则对象或规则数组 [...]'
            style={{ fontSize: 12 }}
          />
        </Space>
      </Modal>

      {/* RuleSet Modal */}
      <Modal
        open={rsModalOpen}
        title={editingRsIdx === null ? '添加 SRS 规则集' : `编辑规则集: ${ruleSets[editingRsIdx]?.tag || ''}`}
        width={600}
        onCancel={() => setRsModalOpen(false)}
        onOk={() => void handleSaveRuleSet()}
        okText="保存规则集"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={rsForm} layout="vertical" size="small">
          <Form.Item name="tag" label="标签 (tag)" rules={[{ required: true, whitespace: true }]}>
            <Input placeholder="例如 geosite-cn" />
          </Form.Item>
          <div className="mcui-form-grid-2">
            <Form.Item name="type" label="类型 (type)" rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'remote', label: 'remote (远程下载)' },
                  { value: 'local', label: 'local (节点本地文件)' },
                ]}
              />
            </Form.Item>
            <Form.Item name="format" label="格式 (format)" rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'binary', label: 'binary (.srs)' },
                  { value: 'source', label: 'source (.json)' },
                ]}
              />
            </Form.Item>
          </div>
          {rsType === 'remote' ? (
            <>
              <Form.Item name="url" label="远程 URL" rules={[{ required: true, message: '请输入远程 SRS URL' }]}>
                <Input placeholder="https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs" />
              </Form.Item>
              <div className="mcui-form-grid-2">
                <Form.Item name="download_detour" label="下载出站 (download_detour)">
                  <Select allowClear placeholder="留空使用默认出站" options={targetTags.map((t) => ({ value: t, label: t }))} />
                </Form.Item>
                <Form.Item name="update_interval" label="更新周期 (update_interval)">
                  <Input placeholder="1d" />
                </Form.Item>
              </div>
            </>
          ) : (
            <Form.Item name="path" label="本地文件路径 (path)" rules={[{ required: true, message: '请输入文件路径' }]}>
              <Input placeholder="/etc/sing-box/rules/custom.srs" />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </Space>
  );
}
