import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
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
import type { XrayRoutingBalancer } from '../api';
import { useI18n } from '../i18n';
import {
  balancerTagFromLoopback,
  ensureBalancerLoopback,
  findBalancerFallbackCycle,
  isBalancerLoopbackTag,
  loopbackTagFor,
  propagateBalancerTagRename,
  removeBalancerLoopbackIfOrphaned,
  resolveLoopbackFallback,
  syncObservatories,
} from './templateHelpers';
import type { XrayTemplateState } from './types';

const { Text } = Typography;

export interface BalancersSectionProps {
  template: XrayTemplateState;
  mutateTemplate: (mutator: (draft: XrayTemplateState) => void) => void;
}

interface BalancerFormState {
  tag: string;
  selector: string[];
  strategy: 'random' | 'roundRobin' | 'leastPing' | 'leastLoad';
  fallbackTarget?: string; // outbound tag or 'balancer:<tag>'
  expected?: number;
  maxRTT?: string;
  tolerance?: number;
  baselines?: string[];
  costs?: { match: string; value: number; regexp: boolean }[];
}

export default function BalancersSection({ template, mutateTemplate }: BalancersSectionProps) {
  const { tx } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [form] = Form.useForm<BalancerFormState>();

  const balancerStrategies = useMemo(
    () => [
      { value: 'random', label: tx('Random (随机)', 'Random') },
      { value: 'roundRobin', label: tx('RoundRobin (轮询)', 'RoundRobin') },
      {
        value: 'leastPing',
        label: tx(
          'LeastPing (最低延迟，自动启用 Observatory)',
          'LeastPing (lowest latency, auto-enables Observatory)',
        ),
      },
      {
        value: 'leastLoad',
        label: tx(
          'LeastLoad (最低负载，自动启用 BurstObservatory)',
          'LeastLoad (lowest load, auto-enables BurstObservatory)',
        ),
      },
    ],
    [tx],
  );

  const strategy = Form.useWatch('strategy', form) || 'random';
  const balancers = template.routing?.balancers || [];
  const outbounds = template.outbounds || [];

  const outboundTags = useMemo(
    () =>
      outbounds
        .map((o) => o.tag)
        .filter((t) => Boolean(t) && t !== 'mcui-api' && !isBalancerLoopbackTag(t)),
    [outbounds],
  );

  const editingBalancer = editingIdx !== null ? balancers[editingIdx] : null;
  const originalTag = editingBalancer?.tag;

  const fallbackOptions = useMemo(() => {
    const obGroup = outboundTags.map((tag) => ({
      label: tx(`出站: ${tag}`, `Outbound: ${tag}`),
      value: `ob:${tag}`,
    }));
    const blGroup = balancers
      .map((b) => b.tag)
      .filter((t) => Boolean(t) && t !== originalTag)
      .map((tag) => ({
        label: tx(`均衡器(自动回环): ${tag}`, `Balancer (auto loopback): ${tag}`),
        value: `bl:${tag}`,
      }));
    const groups = [];
    if (obGroup.length > 0) groups.push({ label: tx('出站节点', 'Outbounds'), options: obGroup });
    if (blGroup.length > 0) groups.push({ label: tx('其他负载均衡器', 'Other Balancers'), options: blGroup });
    return groups;
  }, [outboundTags, balancers, originalTag, tx]);

  useEffect(() => {
    if (!modalOpen) return;
    if (!editingBalancer) {
      form.resetFields();
      form.setFieldsValue({
        tag: `balancer-${balancers.length + 1}`,
        selector: [],
        strategy: 'random',
        baselines: [],
        costs: [],
      });
      return;
    }

    let fallbackTarget: string | undefined;
    if (editingBalancer.fallbackTag) {
      if (isBalancerLoopbackTag(editingBalancer.fallbackTag)) {
        const resolved = resolveLoopbackFallback(template, editingBalancer.fallbackTag);
        fallbackTarget = `bl:${resolved}`;
      } else {
        fallbackTarget = `ob:${editingBalancer.fallbackTag}`;
      }
    }
    const stSettings = (editingBalancer.strategy?.settings || {}) as Record<string, any>;
    form.resetFields();
    form.setFieldsValue({
      tag: editingBalancer.tag,
      selector: editingBalancer.selector || [],
      strategy: (editingBalancer.strategy?.type || 'random') as BalancerFormState['strategy'],
      fallbackTarget,
      expected: typeof stSettings.expected === 'number' ? stSettings.expected : undefined,
      maxRTT: typeof stSettings.maxRTT === 'string' ? stSettings.maxRTT : undefined,
      tolerance: typeof stSettings.tolerance === 'number' ? stSettings.tolerance : undefined,
      baselines: Array.isArray(stSettings.baselines) ? stSettings.baselines : [],
      costs: Array.isArray(stSettings.costs) ? stSettings.costs : [],
    });
  }, [modalOpen, editingBalancer, balancers.length, template, form]);

  const handleSave = async () => {
    const vals = await form.validateFields();
    const newTag = vals.tag.trim();
    if (!vals.selector || vals.selector.length === 0) {
      message.error(tx('至少需要一个出站匹配前缀 (selector)', 'At least one outbound selector prefix is required'));
      return;
    }

    let nextFallbackTag: string | undefined;
    let targetBalancerForLoopback: string | undefined;
    if (vals.fallbackTarget) {
      if (vals.fallbackTarget.startsWith('bl:')) {
        targetBalancerForLoopback = vals.fallbackTarget.slice(3);
        const cycle = findBalancerFallbackCycle(balancers, newTag, targetBalancerForLoopback);
        if (cycle) {
          message.error(
            tx(
              `回落目标形成环路：${cycle.join(' -> ')}`,
              `Fallback targets form a cycle: ${cycle.join(' -> ')}`,
            ),
          );
          return;
        }
        nextFallbackTag = loopbackTagFor(targetBalancerForLoopback);
      } else if (vals.fallbackTarget.startsWith('ob:')) {
        nextFallbackTag = vals.fallbackTarget.slice(3);
      } else {
        nextFallbackTag = vals.fallbackTarget;
      }
    }

    const strategyObj: NonNullable<XrayRoutingBalancer['strategy']> = { type: vals.strategy };
    if (vals.strategy === 'leastLoad') {
      const stSettings: Record<string, any> = {};
      if (vals.expected && vals.expected > 0) stSettings.expected = vals.expected;
      if (vals.maxRTT?.trim()) stSettings.maxRTT = vals.maxRTT.trim();
      if (vals.tolerance !== undefined && vals.tolerance >= 0) stSettings.tolerance = vals.tolerance;
      if (vals.baselines && vals.baselines.length > 0) stSettings.baselines = vals.baselines;
      if (vals.costs && vals.costs.length > 0) {
        stSettings.costs = vals.costs.filter((c) => c?.match?.trim());
      }
      if (Object.keys(stSettings).length > 0) {
        strategyObj.settings = stSettings;
      }
    }

    const nextBalancer: XrayRoutingBalancer = {
      tag: newTag,
      selector: vals.selector,
      strategy: strategyObj,
    };

    if (nextFallbackTag) {
      nextBalancer.fallbackTag = nextFallbackTag;
    }

    mutateTemplate((draft) => {
      if (!draft.routing) draft.routing = { rules: [] };
      if (!Array.isArray(draft.routing.balancers)) draft.routing.balancers = [];

      const oldFallback = editingBalancer?.fallbackTag;
      if (editingIdx === null) {
        draft.routing.balancers.push(nextBalancer);
      } else {
        if (originalTag && originalTag !== newTag) {
          propagateBalancerTagRename(draft, originalTag, newTag);
        }
        draft.routing.balancers[editingIdx] = nextBalancer;
      }

      if (targetBalancerForLoopback) {
        ensureBalancerLoopback(draft, targetBalancerForLoopback, tx);
      }
      if (oldFallback && isBalancerLoopbackTag(oldFallback)) {
        const oldTarget = balancerTagFromLoopback(oldFallback);
        if (oldTarget && oldTarget !== targetBalancerForLoopback) {
          removeBalancerLoopbackIfOrphaned(draft, oldTarget);
        }
      }

      syncObservatories(draft);
    });

    setModalOpen(false);
    message.success(
      editingIdx === null
        ? tx('已添加负载均衡器', 'Balancer added')
        : tx('已更新负载均衡器', 'Balancer updated'),
    );
  };

  const handleDelete = (idx: number) => {
    const target = balancers[idx];
    if (!target) return;
    mutateTemplate((draft) => {
      const oldFallback = target.fallbackTag;
      draft.routing.balancers?.splice(idx, 1);
      if (Array.isArray(draft.routing.rules)) {
        draft.routing.rules = draft.routing.rules.filter((r) => r.balancerTag !== target.tag);
      }
      if (oldFallback && isBalancerLoopbackTag(oldFallback)) {
        const lbTarget = balancerTagFromLoopback(oldFallback);
        if (lbTarget) removeBalancerLoopbackIfOrphaned(draft, lbTarget);
      }
      removeBalancerLoopbackIfOrphaned(draft, target.tag);
      syncObservatories(draft);
    });
    message.success(tx(`已删除负载均衡器 "${target.tag}"`, `Deleted balancer "${target.tag}"`));
  };

  const columns: ColumnsType<XrayRoutingBalancer & { __idx: number }> = [
    {
      title: 'Tag',
      dataIndex: 'tag',
      width: 150,
      render: (t: string) => <Tag color="purple">{t}</Tag>,
    },
    {
      title: tx('出站匹配 (selector)', 'Outbound Selector'),
      render: (_, row) => (
        <Space wrap size={4}>
          {(row.selector || []).map((s) => (
            <Tag key={s}>{s}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: tx('调度策略', 'Strategy'),
      width: 130,
      render: (_, row) => <Tag color="blue">{row.strategy?.type || 'random'}</Tag>,
    },
    {
      title: tx('回落目标 (fallbackTag)', 'Fallback (fallbackTag)'),
      width: 190,
      render: (_, row) => {
        if (!row.fallbackTag) return <Text type="secondary">-</Text>;
        if (isBalancerLoopbackTag(row.fallbackTag)) {
          return (
            <Tag color="geekblue">
              {tx('回环均衡', 'Loopback Balancer')}: {resolveLoopbackFallback(template, row.fallbackTag)}
            </Tag>
          );
        }
        return <Tag color="orange">{row.fallbackTag}</Tag>;
      },
    },
    {
      title: tx('操作', 'Actions'),
      width: 130,
      render: (_, row) => (
        <Space size={4}>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => {
              setEditingIdx(row.__idx);
              setModalOpen(true);
            }}
          >
            {tx('编辑', 'Edit')}
          </Button>
          <Popconfirm
            title={tx(`确认删除均衡器 "${row.tag}"？`, `Delete balancer "${row.tag}"?`)}
            onConfirm={() => handleDelete(row.__idx)}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const rows = useMemo(() => balancers.map((b, idx) => ({ ...b, __idx: idx })), [balancers]);

  const obs = template.observatory;
  const burst = template.burstObservatory;

  return (
    <>
      <Tabs
        type="card"
        items={[
          {
            key: 'list',
            label: tx(`均衡器列表 (${balancers.length})`, `Balancers (${balancers.length})`),
            children: (
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => {
                      setEditingIdx(null);
                      setModalOpen(true);
                    }}
                  >
                    {tx('添加负载均衡器', 'Add Balancer')}
                  </Button>
                  <Text type="secondary">
                    {tx(
                      '使用 leastPing / leastLoad 或配置了 fallbackTag 时，系统会自动同步 observatory / burstObservatory。',
                      'Observatory / burstObservatory is automatically synced when using leastPing / leastLoad or configuring fallbackTag.',
                    )}
                  </Text>
                </Space>

                <Table
                  rowKey="__idx"
                  size="small"
                  scroll={{ x: 700 }}
                  columns={columns}
                  dataSource={rows}
                  pagination={false}
                  locale={{ emptyText: <Empty description={tx('暂无负载均衡器', 'No balancers configured')} /> }}
                />
              </Space>
            ),
          },
          {
            key: 'observatory',
            label: tx(
              `连接测速器 (${burst ? 'BurstObservatory' : obs ? 'Observatory' : '未启用'})`,
              `Connection Prober (${burst ? 'BurstObservatory' : obs ? 'Observatory' : 'Disabled'})`,
            ),
            children: !obs && !burst ? (
              <Empty
                description={tx(
                  '当前没有需要测速的均衡器。添加 leastPing / leastLoad 或设置 fallbackTag 后将自动生成测速器配置。',
                  'No balancers currently require probing. Add a leastPing / leastLoad balancer or set fallbackTag to generate prober settings.',
                )}
              />
            ) : (
              <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                {burst && (
                  <div className="mcui-form-section">
                    <div className="mcui-form-section-title">
                      {tx('BurstObservatory 并发测速设置', 'BurstObservatory Concurrent Probing Settings')}
                    </div>
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginBottom: 12 }}
                      title={tx(
                        'leastLoad 或带 fallbackTag 的 random/roundRobin 依赖 burstObservatory，subjectSelector 会随均衡器列表自动同步。',
                        'leastLoad or random/roundRobin with fallbackTag relies on burstObservatory; subjectSelector syncs automatically with balancers.',
                      )}
                    />
                    <div style={{ marginBottom: 12 }}>
                      <Text strong>{tx('自动探测目标 (subjectSelector)', 'Auto Probe Targets (subjectSelector)')}</Text>
                      <div style={{ marginTop: 6 }}>
                        <Space wrap>
                          {(burst.subjectSelector || []).map((sel: string) => (
                            <Tag key={sel} color="blue">
                              {sel}
                            </Tag>
                          ))}
                        </Space>
                      </div>
                    </div>

                    <div className="mcui-form-grid-3">
                      <div className="mcui-field">
                        <Text className="mcui-field-label">
                          {tx('测速目标 URL (destination)', 'Probe Target URL (destination)')}
                        </Text>
                        <Input
                          value={burst.pingConfig?.destination || ''}
                          onChange={(e) =>
                            mutateTemplate((d) => {
                              if (!d.burstObservatory) return;
                              d.burstObservatory.pingConfig = {
                                ...(d.burstObservatory.pingConfig || {}),
                                destination: e.target.value,
                              };
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">
                          {tx('探测周期 (interval)', 'Probe Interval (interval)')}
                        </Text>
                        <Input
                          value={burst.pingConfig?.interval || '1m'}
                          onChange={(e) =>
                            mutateTemplate((d) => {
                              if (!d.burstObservatory) return;
                              d.burstObservatory.pingConfig = {
                                ...(d.burstObservatory.pingConfig || {}),
                                interval: e.target.value,
                              };
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">{tx('超时时间 (timeout)', 'Timeout (timeout)')}</Text>
                        <Input
                          value={burst.pingConfig?.timeout || '5s'}
                          onChange={(e) =>
                            mutateTemplate((d) => {
                              if (!d.burstObservatory) return;
                              d.burstObservatory.pingConfig = {
                                ...(d.burstObservatory.pingConfig || {}),
                                timeout: e.target.value,
                              };
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">
                          {tx('采样次数 (sampling)', 'Sampling Count (sampling)')}
                        </Text>
                        <InputNumber
                          min={1}
                          style={{ width: '100%' }}
                          value={burst.pingConfig?.sampling ?? 2}
                          onChange={(v) =>
                            mutateTemplate((d) => {
                              if (!d.burstObservatory) return;
                              d.burstObservatory.pingConfig = {
                                ...(d.burstObservatory.pingConfig || {}),
                                sampling: v ?? 2,
                              };
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">
                          {tx('HTTP 方法 (httpMethod)', 'HTTP Method (httpMethod)')}
                        </Text>
                        <Select
                          style={{ width: '100%' }}
                          value={burst.pingConfig?.httpMethod || 'HEAD'}
                          options={['HEAD', 'GET'].map((v) => ({ value: v, label: v }))}
                          onChange={(v) =>
                            mutateTemplate((d) => {
                              if (!d.burstObservatory) return;
                              d.burstObservatory.pingConfig = {
                                ...(d.burstObservatory.pingConfig || {}),
                                httpMethod: v,
                              };
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">
                          {tx('连通性检查 URL (connectivity，可选)', 'Connectivity Check URL (connectivity, optional)')}
                        </Text>
                        <Input
                          value={burst.pingConfig?.connectivity || ''}
                          onChange={(e) =>
                            mutateTemplate((d) => {
                              if (!d.burstObservatory) return;
                              d.burstObservatory.pingConfig = {
                                ...(d.burstObservatory.pingConfig || {}),
                                connectivity: e.target.value,
                              };
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}

                {obs && (
                  <div className="mcui-form-section">
                    <div className="mcui-form-section-title">
                      {tx('Observatory 后台测速设置', 'Observatory Background Probing Settings')}
                    </div>
                    <div style={{ marginBottom: 12 }}>
                      <Text strong>{tx('自动探测目标 (subjectSelector)', 'Auto Probe Targets (subjectSelector)')}</Text>
                      <div style={{ marginTop: 6 }}>
                        <Space wrap>
                          {(obs.subjectSelector || []).map((sel: string) => (
                            <Tag key={sel} color="blue">
                              {sel}
                            </Tag>
                          ))}
                        </Space>
                      </div>
                    </div>
                    <div className="mcui-form-grid-2-switch">
                      <div className="mcui-field">
                        <Text className="mcui-field-label">{tx('测速 URL (probeURL)', 'Probe URL (probeURL)')}</Text>
                        <Input
                          value={obs.probeURL || ''}
                          onChange={(e) =>
                            mutateTemplate((d) => {
                              if (d.observatory) d.observatory.probeURL = e.target.value;
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">
                          {tx('探测间隔 (probeInterval)', 'Probe Interval (probeInterval)')}
                        </Text>
                        <Input
                          value={obs.probeInterval || '1m'}
                          onChange={(e) =>
                            mutateTemplate((d) => {
                              if (d.observatory) d.observatory.probeInterval = e.target.value;
                            })
                          }
                        />
                      </div>
                      <div className="mcui-field">
                        <Text className="mcui-field-label">{tx('并发测速', 'Concurrent Probing')}</Text>
                        <div style={{ paddingTop: 4 }}>
                          <Switch
                            checked={obs.enableConcurrency !== false}
                            onChange={(checked) =>
                              mutateTemplate((d) => {
                                if (d.observatory) d.observatory.enableConcurrency = checked;
                              })
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={modalOpen}
        title={
          editingIdx === null
            ? tx('添加负载均衡器', 'Add Balancer')
            : tx(`编辑负载均衡器：${originalTag || ''}`, `Edit Balancer: ${originalTag || ''}`)
        }
        width={680}
        onCancel={() => setModalOpen(false)}
        onOk={handleSave}
        okText={tx('保存', 'Save')}
        cancelText={tx('取消', 'Cancel')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" size="middle">
          <div className="mcui-form-grid-2">
            <Form.Item
              label={tx('均衡器 Tag', 'Balancer Tag')}
              name="tag"
              rules={[
                { required: true, message: tx('请输入均衡器 Tag', 'Please enter a balancer tag') },
                {
                  validator: async (_, val) => {
                    const clean = (val || '').trim();
                    if (!clean) return;
                    if (['mcui-api', 'direct', 'blocked'].includes(clean)) {
                      throw new Error(tx('不能使用保留 Tag', 'Cannot use a reserved tag'));
                    }
                    const dupBalancer = balancers.some(
                      (b, idx) => idx !== editingIdx && b.tag === clean,
                    );
                    const dupOutbound = outbounds.some((o) => o.tag === clean);
                    if (dupBalancer || dupOutbound) {
                      throw new Error(
                        tx(
                          `Tag "${clean}" 已被其他出站或均衡器使用`,
                          `Tag "${clean}" is already used by another outbound or balancer`,
                        ),
                      );
                    }
                  },
                },
              ]}
            >
              <Input placeholder={tx('例如 proxy-pool', 'e.g. proxy-pool')} />
            </Form.Item>

            <Form.Item label={tx('调度策略 (strategy.type)', 'Strategy (strategy.type)')} name="strategy" rules={[{ required: true }]}>
              <Select options={balancerStrategies} />
            </Form.Item>
          </div>

          <Form.Item
            label={tx(
              '出站匹配选择器 (selector，按 Tag 前缀匹配多个出站)',
              'Outbound Selector (selector, matches outbounds by tag prefix)',
            )}
            name="selector"
            rules={[{ required: true, message: tx('请至少输入或选择一个出站 Tag 前缀', 'Please enter or select at least one outbound tag prefix') }]}
          >
            <Select
              mode="tags"
              options={outboundTags.map((t) => ({ value: t, label: t }))}
              placeholder={tx('例如 proxy- (匹配所有 proxy- 开头的出站)', 'e.g. proxy- (matches all outbounds starting with proxy-)')}
            />
          </Form.Item>

          <Form.Item
            label={tx(
              '回落目标 (fallbackTag，所有候选不可用时转发至此)',
              'Fallback Target (fallbackTag, used when all candidates fail)',
            )}
            name="fallbackTarget"
            tooltip={tx(
              '支持选择单出站，或选择另一个均衡器（自动生成 _bl_ 回环出站与路由规则）',
              'Select a single outbound or another balancer (auto-generates _bl_ loopback outbound and routing rule)',
            )}
          >
            <Select
              allowClear
              options={fallbackOptions}
              placeholder={tx('可选回落出站或均衡器', 'Optional fallback outbound or balancer')}
            />
          </Form.Item>

          {strategy === 'leastLoad' && (
            <div className="mcui-form-section">
              <div className="mcui-form-section-title">
                {tx('LeastLoad 高级参数', 'LeastLoad Advanced Settings')}
              </div>
              <div className="mcui-form-grid-3">
                <Form.Item label={tx('期望可用数 (expected)', 'Expected Healthy Count (expected)')} name="expected">
                  <InputNumber min={1} style={{ width: '100%' }} />
                </Form.Item>
                <Form.Item label={tx('最大 RTT (maxRTT)', 'Max RTT (maxRTT)')} name="maxRTT">
                  <Input placeholder="1s" />
                </Form.Item>
                <Form.Item label={tx('带宽波动容差 (tolerance)', 'Bandwidth Tolerance (tolerance)')} name="tolerance">
                  <InputNumber min={0} step={0.01} style={{ width: '100%' }} />
                </Form.Item>
              </div>
              <Form.Item label={tx('Baselines (如 100ms)', 'Baselines (e.g. 100ms)')} name="baselines">
                <Select mode="tags" placeholder={tx('输入基准延迟，如 100ms, 500ms', 'Enter baseline latencies, e.g. 100ms, 500ms')} />
              </Form.Item>
              <Form.List name="costs">
                {(fields, { add, remove }) => (
                  <div>
                    <Space style={{ marginBottom: 8 }}>
                      <Text strong>{tx('节点权重调节 (Costs)', 'Node Weight Adjustment (Costs)')}</Text>
                      <Button
                        size="small"
                        icon={<PlusOutlined />}
                        onClick={() => add({ match: '', value: 1, regexp: false })}
                      >
                        {tx('添加权重', 'Add Cost')}
                      </Button>
                    </Space>
                    {fields.map((field) => (
                      <div key={field.key} className="mcui-inline-row" style={{ marginBottom: 8 }}>
                        <Form.Item name={[field.name, 'match']} style={{ flex: 1, minWidth: 160, marginBottom: 0 }}>
                          <Input placeholder={tx('Tag 前缀或正则', 'Tag prefix or regexp')} />
                        </Form.Item>
                        <Form.Item name={[field.name, 'value']} style={{ marginBottom: 0 }}>
                          <InputNumber step={0.1} placeholder={tx('权重', 'Weight')} style={{ width: 100 }} />
                        </Form.Item>
                        <Form.Item name={[field.name, 'regexp']} valuePropName="checked" style={{ marginBottom: 0 }}>
                          <Switch checkedChildren={tx('正则', 'Regexp')} unCheckedChildren={tx('前缀', 'Prefix')} />
                        </Form.Item>
                        <Button danger size="small" onClick={() => remove(field.name)}>
                          {tx('删除', 'Delete')}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </Form.List>
            </div>
          )}
        </Form>
      </Modal>
    </>
  );
}
