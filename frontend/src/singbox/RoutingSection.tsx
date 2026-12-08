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
import { useI18n } from '../i18n';
import {
  getSingboxRuleActions,
  getSingboxRulePresets,
  getSingboxSrsPresets,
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
  const { tx } = useI18n();
  const [ruleModalOpen, setRuleModalOpen] = useState(false);

  const ruleActions = getSingboxRuleActions(tx);
  const rulePresets = getSingboxRulePresets(tx);
  const srsPresets = getSingboxSrsPresets(tx);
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
      message.error(tx('JSON 语法有误，无法切回表单', 'Invalid JSON syntax, cannot switch back to form'));
    }
  };

  const handleSaveRule = async () => {
    let built: SingboxRouteRule;
    if (ruleTab === 'json') {
      try {
        built = JSON.parse(ruleJsonText) as SingboxRouteRule;
      } catch {
        message.error(tx('规则 JSON 语法有误', 'Invalid rule JSON syntax'));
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
    message.success(
      editingRuleIdx === null
        ? tx('已添加路由规则', 'Added routing rule')
        : tx('已更新路由规则', 'Updated routing rule'),
    );
  };

  const handleApplyPreset = (presetKey: string) => {
    const preset = rulePresets.find((p) => p.key === presetKey);
    if (!preset) return;
    mutateTemplate((draft) => {
      if (!draft.route.rules) draft.route.rules = [];
      draft.route.rules.push(JSON.parse(JSON.stringify(preset.rule)));
      if (preset.requiredRuleSet && !draft.ruleSet.some((r) => r.tag === preset.requiredRuleSet!.tag)) {
        draft.ruleSet.push(JSON.parse(JSON.stringify(preset.requiredRuleSet)));
      }
      if (presetKey === 'direct-cn' && !draft.ruleSet.some((r) => r.tag === 'geoip-cn')) {
        const geoipPreset = srsPresets.find((p) => p.ruleSet.tag === 'geoip-cn');
        if (geoipPreset) draft.ruleSet.push(JSON.parse(JSON.stringify(geoipPreset.ruleSet)));
      }
    });
    message.success(tx(`已插入预设规则：${preset.label}`, `Inserted preset rule: ${preset.label}`));
  };

  const handleImportRules = () => {
    try {
      const parsed = JSON.parse(importText);
      const list: SingboxRouteRule[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? [parsed as SingboxRouteRule]
          : [];
      if (list.length === 0) throw new Error(tx('请输入路由规则 JSON 对象或数组', 'Please enter a routing rule JSON object or array'));
      mutateTemplate((draft) => {
        if (importMode === 'replace') draft.route.rules = list;
        else draft.route.rules = [...(draft.route.rules || []), ...list];
      });
      setImportOpen(false);
      setImportText('');
      message.success(
        importMode === 'replace'
          ? tx(`已替换 ${list.length} 条规则`, `Replaced with ${list.length} rule(s)`)
          : tx(`已追加 ${list.length} 条规则`, `Appended ${list.length} rule(s)`),
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : tx('JSON 解析失败', 'Failed to parse JSON'));
    }
  };

  const handleSaveRuleSet = async () => {
    const vals = await rsForm.validateFields();
    const tag = vals.tag.trim();
    const originalTag = editingRsIdx !== null ? ruleSets[editingRsIdx]?.tag : undefined;
    if (tag !== originalTag && ruleSets.some((r) => r.tag === tag)) {
      message.error(tx(`规则集标签 "${tag}" 已存在`, `Rule set tag "${tag}" already exists`));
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
    message.success(
      editingRsIdx === null
        ? tx(`已添加规则集 ${tag}`, `Added rule set ${tag}`)
        : tx(`已更新规则集 ${tag}`, `Updated rule set ${tag}`),
    );
  };

  const ruleColumns: ColumnsType<SingboxRouteRule & { __idx: number }> = [
    {
      title: tx('顺序', 'Order'),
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
      title: tx('匹配条件', 'Match Conditions'),
      render: (_, row) => <Text style={{ fontSize: 12.5 }}>{summarizeRouteRule(row, tx)}</Text>,
    },
    {
      title: tx('动作 / 目标', 'Action / Target'),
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
      title: tx('操作', 'Actions'),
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
            {tx('编辑', 'Edit')}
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
            {tx('复制', 'Duplicate')}
          </Button>
          <Popconfirm
            title={tx('确认删除此路由规则？', 'Delete this routing rule?')}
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
      title: tx('标签 (tag)', 'Tag'),
      dataIndex: 'tag',
      width: 200,
      render: (tag) => <Text strong className="mono">{tag}</Text>,
    },
    {
      title: tx('类型 / 格式', 'Type / Format'),
      width: 150,
      render: (_, row) => (
        <Space size={4}>
          <Tag color={row.type === 'remote' ? 'blue' : 'green'}>{row.type}</Tag>
          <Tag>{row.format || 'binary'}</Tag>
        </Space>
      ),
    },
    {
      title: tx('地址 / 路径', 'URL / Path'),
      render: (_, row) => (
        <Text className="mono" style={{ fontSize: 12 }} ellipsis={{ tooltip: row.url || row.path }}>
          {row.url || row.path || '-'}
        </Text>
      ),
    },
    {
      title: tx('下载出站', 'Download Detour'),
      width: 120,
      render: (_, row) => (row.download_detour ? <Tag>{row.download_detour}</Tag> : <Text type="secondary">{tx('默认', 'Default')}</Text>),
    },
    {
      title: tx('操作', 'Actions'),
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
            {tx('编辑', 'Edit')}
          </Button>
          <Popconfirm
            title={tx(`确认删除规则集 "${row.tag}"？`, `Delete rule set "${row.tag}"?`)}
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
            <Text strong>{tx('默认出站 (route.final)：', 'Default Outbound (route.final):')}</Text>
            <Select
              allowClear
              style={{ minWidth: 200 }}
              placeholder={tx('选择默认出站', 'Select default outbound')}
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
              <Text type="secondary">{tx('自动探测接口：', 'Auto Detect Interface:')}</Text>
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
              {tx('添加规则', 'Add Rule')}
            </Button>
            <Dropdown
              menu={{
                items: rulePresets.map((p) => ({ key: p.key, label: p.label })),
                onClick: ({ key }) => handleApplyPreset(key),
              }}
            >
              <Button>{tx('插入常用分流预设', 'Insert Rule Preset')}</Button>
            </Dropdown>
            <Button
              icon={<ImportOutlined />}
              onClick={() => {
                setImportText('');
                setImportOpen(true);
              }}
            >
              {tx('导入规则 JSON', 'Import Rules JSON')}
            </Button>
            <Button
              icon={<CopyOutlined />}
              onClick={() =>
                copyToClipboard(JSON.stringify(rules, null, 2))
                  .then(() => message.success(tx('已复制路由规则 JSON', 'Copied routing rules JSON')))
                  .catch((e: unknown) => message.error(e instanceof Error ? e.message : tx('复制失败', 'Copy failed')))
              }
            >
              {tx('复制规则', 'Copy Rules')}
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
        locale={{ emptyText: <Empty description={tx('暂无路由规则，将全部走默认出站', 'No routing rules; all traffic uses the default outbound')} /> }}
      />

      <Divider style={{ margin: '12px 0' }} />

      <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
        <div>
          <Text strong>{tx('SRS 规则集管理 (route.rule_set)', 'SRS Rule Set Management (route.rule_set)')}</Text>
          <div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {tx(
                '配置远程或本地 .srs 规则集后，即可在上方路由规则的「规则集」下拉框中直接引用。',
                'After configuring remote or local .srs rule sets, you can reference them in the Rule Set dropdown above.',
              )}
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
            {tx('添加规则集', 'Add Rule Set')}
          </Button>
          <Dropdown
            menu={{
              items: srsPresets.map((p, i) => ({ key: String(i), label: p.label })),
              onClick: ({ key }) => {
                const preset = srsPresets[Number(key)];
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
                message.success(tx(`已添加规则集预设：${preset.ruleSet.tag}`, `Added rule set preset: ${preset.ruleSet.tag}`));
              },
            }}
          >
            <Button>{tx('快速添加常用 SRS', 'Quick Add Common SRS')}</Button>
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
        locale={{ emptyText: <Empty description={tx('暂无 SRS 规则集', 'No SRS rule sets configured')} /> }}
      />

      {/* Rule Modal */}
      <Modal
        open={ruleModalOpen}
        title={
          editingRuleIdx === null
            ? tx('添加路由规则', 'Add Routing Rule')
            : tx(`编辑路由规则 #${editingRuleIdx + 1}`, `Edit Routing Rule #${editingRuleIdx + 1}`)
        }
        width={720}
        onCancel={() => setRuleModalOpen(false)}
        onOk={() => void handleSaveRule()}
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
                <Form form={ruleForm} layout="vertical" size="small">
                  <div className="mcui-form-grid-2">
                    <Form.Item name="action" label={tx('匹配动作 (action)', 'Action (action)')} rules={[{ required: true }]}>
                      <Select options={ruleActions} />
                    </Form.Item>
                    {action === 'route' && (
                      <Form.Item
                        name="outbound"
                        label={tx('目标出站 (outbound)', 'Target Outbound (outbound)')}
                        rules={[{ required: true, message: tx('请选择目标出站', 'Please select target outbound') }]}
                      >
                        <Select options={targetTags.map((t) => ({ value: t, label: t }))} />
                      </Form.Item>
                    )}
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="inbound" label={tx('来源入站标签 (inbound)', 'Source Inbound Tag (inbound)')}>
                      <Select mode="tags" allowClear placeholder={tx('留空匹配所有入站', 'Leave blank to match all inbounds')} options={inboundTagOptions} />
                    </Form.Item>
                    <Form.Item name="auth_user" label={tx('认证用户 (auth_user)', 'Auth User (auth_user)')}>
                      <Select mode="tags" allowClear placeholder={tx('按客户邮箱分流', 'Route by client email')} options={clientEmailOptions} />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="protocol" label={tx('嗅探协议 (protocol)', 'Sniffed Protocol (protocol)')}>
                      <Select
                        mode="tags"
                        allowClear
                        options={['http', 'tls', 'quic', 'dns', 'bittorrent'].map((v) => ({ value: v, label: v }))}
                      />
                    </Form.Item>
                    <Form.Item name="network" label={tx('传输网络 (network)', 'Network (network)')}>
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

                  <Form.Item name="rule_set" label={tx('匹配规则集 (rule_set)', 'Rule Set (rule_set)')}>
                    <Select
                      mode="multiple"
                      allowClear
                      placeholder={tx('选择已配置的 SRS 规则集', 'Select configured SRS rule sets')}
                      options={ruleSets.map((rs) => ({ value: rs.tag, label: rs.tag }))}
                    />
                  </Form.Item>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="domain" label={tx('精确域名 (domain，每行或逗号分隔)', 'Exact Domain (domain, line or comma-separated)')}>
                      <Input.TextArea rows={3} placeholder="example.com" />
                    </Form.Item>
                    <Form.Item name="domain_suffix" label={tx('域名后缀 (domain_suffix)', 'Domain Suffix (domain_suffix)')}>
                      <Input.TextArea rows={3} placeholder="cn&#10;google.com" />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="ip_cidr" label={tx('目标 IP / CIDR (ip_cidr)', 'Destination IP / CIDR (ip_cidr)')}>
                      <Input.TextArea rows={3} placeholder="10.0.0.0/8&#10;1.1.1.1/32" />
                    </Form.Item>
                    <Form.Item name="source_ip_cidr" label={tx('源 IP / CIDR (source_ip_cidr)', 'Source IP / CIDR (source_ip_cidr)')}>
                      <Input.TextArea rows={3} placeholder="192.168.1.0/24" />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-2">
                    <Form.Item name="port" label={tx('目标端口 (逗号分隔，如 80, 443)', 'Destination Port (comma-separated, e.g. 80, 443)')}>
                      <Input placeholder="80, 443" />
                    </Form.Item>
                    <Form.Item name="port_range" label={tx('目标端口段 (如 1000:2000)', 'Destination Port Range (e.g. 1000:2000)')}>
                      <Input placeholder="1000:2000" />
                    </Form.Item>
                  </div>

                  <Space size={24}>
                    <Form.Item name="ip_is_private" label={tx('匹配私有 IP (ip_is_private)', 'Match Private IP (ip_is_private)')} valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name="invert" label={tx('反转匹配结果 (invert)', 'Invert Match (invert)')} valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </Space>
                </Form>
              ),
            },
            {
              key: 'json',
              label: tx('原始 JSON', 'Raw JSON'),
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
        title={tx('导入路由规则 JSON', 'Import Routing Rules JSON')}
        width={620}
        onCancel={() => setImportOpen(false)}
        onOk={handleImportRules}
        okText={tx('执行导入', 'Import')}
        cancelText={tx('取消', 'Cancel')}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Radio.Group value={importMode} onChange={(e) => setImportMode(e.target.value)} optionType="button">
            <Radio.Button value="append">{tx('追加到现有规则', 'Append to Existing')}</Radio.Button>
            <Radio.Button value="replace">{tx('替换全部规则', 'Replace All Rules')}</Radio.Button>
          </Radio.Group>
          <Input.TextArea
            className="mono"
            rows={12}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={tx('粘贴单条规则对象或规则数组 [...]', 'Paste a single rule object or array of rules [...]')}
            style={{ fontSize: 12 }}
          />
        </Space>
      </Modal>

      {/* RuleSet Modal */}
      <Modal
        open={rsModalOpen}
        title={
          editingRsIdx === null
            ? tx('添加 SRS 规则集', 'Add SRS Rule Set')
            : tx(`编辑规则集: ${ruleSets[editingRsIdx]?.tag || ''}`, `Edit Rule Set: ${ruleSets[editingRsIdx]?.tag || ''}`)
        }
        width={600}
        onCancel={() => setRsModalOpen(false)}
        onOk={() => void handleSaveRuleSet()}
        okText={tx('保存规则集', 'Save Rule Set')}
        cancelText={tx('取消', 'Cancel')}
        destroyOnHidden
      >
        <Form form={rsForm} layout="vertical" size="small">
          <Form.Item name="tag" label={tx('标签 (tag)', 'Tag (tag)')} rules={[{ required: true, whitespace: true }]}>
            <Input placeholder={tx('例如 geosite-cn', 'e.g. geosite-cn')} />
          </Form.Item>
          <div className="mcui-form-grid-2">
            <Form.Item name="type" label={tx('类型 (type)', 'Type (type)')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'remote', label: tx('remote (远程下载)', 'remote (Remote Download)') },
                  { value: 'local', label: tx('local (节点本地文件)', 'local (Local Node File)') },
                ]}
              />
            </Form.Item>
            <Form.Item name="format" label={tx('格式 (format)', 'Format (format)')} rules={[{ required: true }]}>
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
              <Form.Item name="url" label={tx('远程 URL', 'Remote URL')} rules={[{ required: true, message: tx('请输入远程 SRS URL', 'Please enter remote SRS URL') }]}>
                <Input placeholder="https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs" />
              </Form.Item>
              <div className="mcui-form-grid-2">
                <Form.Item name="download_detour" label={tx('下载出站 (download_detour)', 'Download Detour (download_detour)')}>
                  <Select allowClear placeholder={tx('留空使用默认出站', 'Leave blank to use default outbound')} options={targetTags.map((t) => ({ value: t, label: t }))} />
                </Form.Item>
                <Form.Item name="update_interval" label={tx('更新周期 (update_interval)', 'Update Interval (update_interval)')}>
                  <Input placeholder="1d" />
                </Form.Item>
              </div>
            </>
          ) : (
            <Form.Item name="path" label={tx('本地文件路径 (path)', 'Local File Path (path)')} rules={[{ required: true, message: tx('请输入文件路径', 'Please enter file path') }]}>
              <Input placeholder="/etc/sing-box/rules/custom.srs" />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </Space>
  );
}
