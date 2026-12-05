import { useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EditOutlined,
  GlobalOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, type InboundHostRule, type InboundItem } from './api';
import { useI18n } from './i18n';

interface HostRulesDrawerProps {
  inbound: InboundItem | null;
  onClose: () => void;
}

interface HostRuleFormValues {
  remark: string;
  address: string;
  port: number;
  security: 'same' | 'tls' | 'reality' | 'none';
  sni: string;
  hostHeader: string;
  path: string;
  alpn: string;
  fingerprint: string;
  allowInsecure: '' | 'true' | 'false';
  excludeSubTypes: string[];
  enable: boolean;
}

export default function InboundHostRulesDrawer({ inbound, onClose }: HostRulesDrawerProps) {
  const { tx } = useI18n();
  const qc = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InboundHostRule | null>(null);
  const [form] = Form.useForm<HostRuleFormValues>();

  const { data: rules = [], isLoading } = useQuery({
    queryKey: ['host-rules', inbound?.id],
    queryFn: () => apiRequest<InboundHostRule[]>(`/api/inbounds/${inbound!.id}/host-rules`),
    enabled: !!inbound,
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['host-rules', inbound?.id] });
    qc.invalidateQueries({ queryKey: ['inbounds'] });
  };

  const saveMutation = useMutation({
    mutationFn: (v: HostRuleFormValues) => {
      const payload = {
        remark: v.remark || '',
        address: v.address || '',
        port: v.port || 0,
        security: v.security || 'same',
        sni: v.sni || '',
        hostHeader: v.hostHeader || '',
        path: v.path || '',
        alpn: v.alpn || '',
        fingerprint: v.fingerprint || '',
        allowInsecure: v.allowInsecure || '',
        excludeSubTypes: (v.excludeSubTypes || []).join(','),
        enable: v.enable ?? true,
      };
      if (editing) {
        return apiRequest<InboundHostRule>(`/api/host-rules/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      }
      return apiRequest<InboundHostRule>(`/api/inbounds/${inbound!.id}/host-rules`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      setModalOpen(false);
      setEditing(null);
      invalidate();
      message.success(editing ? tx('Host 覆写规则已更新', 'Host rule updated') : tx('Host 覆写规则已添加', 'Host rule added'));
    },
    onError: (e: Error) => message.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: (rule: InboundHostRule) =>
      apiRequest<InboundHostRule>(`/api/host-rules/${rule.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...rule, enable: !rule.enable }),
      }),
    onSuccess: invalidate,
    onError: (e: Error) => message.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiRequest(`/api/host-rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      message.success(tx('规则已删除', 'Rule deleted'));
    },
    onError: (e: Error) => message.error(e.message),
  });

  const reorderMutation = useMutation({
    mutationFn: (orderedIds: number[]) =>
      apiRequest(`/api/inbounds/${inbound!.id}/host-rules/reorder`, {
        method: 'PUT',
        body: JSON.stringify({ orderedIds }),
      }),
    onSuccess: invalidate,
    onError: (e: Error) => message.error(e.message),
  });

  const moveRule = (idx: number, delta: number) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= rules.length) return;
    const ids = rules.map((r) => r.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(nextIdx, 0, moved);
    reorderMutation.mutate(ids);
  };

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      remark: '',
      address: '',
      port: 0,
      security: 'same',
      sni: '',
      hostHeader: '',
      path: '',
      alpn: '',
      fingerprint: '',
      allowInsecure: '',
      excludeSubTypes: [],
      enable: true,
    });
    setModalOpen(true);
  };

  const openEdit = (rule: InboundHostRule) => {
    setEditing(rule);
    form.setFieldsValue({
      remark: rule.remark,
      address: rule.address,
      port: rule.port || 0,
      security: (rule.security || 'same') as HostRuleFormValues['security'],
      sni: rule.sni,
      hostHeader: rule.hostHeader,
      path: rule.path,
      alpn: rule.alpn,
      fingerprint: rule.fingerprint,
      allowInsecure: rule.allowInsecure || '',
      excludeSubTypes: rule.excludeSubTypes
        ? rule.excludeSubTypes
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
      enable: rule.enable,
    });
    setModalOpen(true);
  };

  return (
    <>
      <Drawer
        title={
          <Space size={8}>
            <GlobalOutlined />
            <span>
              {tx('订阅与转发覆写 (Host Rules)', 'Subscription Host Overrides')}
              {inbound ? ` — ${inbound.remark}` : ''}
            </span>
          </Space>
        }
        open={!!inbound}
        onClose={onClose}
        size="large"
        extra={
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreate}>
            {tx('新增规则', 'Add Rule')}
          </Button>
        }
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            title={tx('CDN / 中转覆写说明', 'How Host Overrides Work')}
            description={tx(
              '当该入站存在任意一条「已启用」的 Host 规则时，订阅与分享链接将按以下规则顺序展开节点（支持单条规则填写多个优选 IP/域名，每行一个），不再输出默认的节点 PublicHost。全部停用或清空后自动恢复默认地址。',
              'When one or more enabled rules exist, subscriptions expand them in order (multiple addresses per rule supported, one per line) instead of emitting the node PublicHost. Disabling or removing all rules restores the default endpoint.',
            )}
          />

          {!isLoading && rules.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={tx('暂无 Host 覆写规则，当前使用节点默认公网地址', 'No host rules yet; using node default public host')}
            >
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
                {tx('添加第一条覆写规则', 'Add First Rule')}
              </Button>
            </Empty>
          ) : (
            <Space orientation="vertical" size={10} style={{ width: '100%' }}>
              {rules.map((rule, idx) => {
                const addrs = rule.address
                  .split(/[\n,;]+/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                const excludes = rule.excludeSubTypes
                  ? rule.excludeSubTypes
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  : [];
                return (
                  <div
                    key={rule.id}
                    className="code-box"
                    style={{
                      padding: '12px 14px',
                      opacity: rule.enable ? 1 : 0.6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <Space size={8} wrap>
                        <Switch
                          size="small"
                          checked={rule.enable}
                          loading={toggleMutation.isPending && toggleMutation.variables?.id === rule.id}
                          onChange={() => toggleMutation.mutate(rule)}
                        />
                        <Typography.Text strong>{rule.remark || inbound?.remark || `#${idx + 1}`}</Typography.Text>
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          {addrs.length > 1
                            ? `${addrs[0]} +${addrs.length - 1}`
                            : addrs[0]}
                          :{rule.port > 0 ? rule.port : inbound?.port}
                        </Tag>
                        {rule.security && rule.security !== 'same' && (
                          <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                            {rule.security.toUpperCase()}
                          </Tag>
                        )}
                      </Space>
                      <Space size={4}>
                        <Tooltip title={tx('上移', 'Move up')}>
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowUpOutlined />}
                            disabled={idx === 0 || reorderMutation.isPending}
                            onClick={() => moveRule(idx, -1)}
                          />
                        </Tooltip>
                        <Tooltip title={tx('下移', 'Move down')}>
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowDownOutlined />}
                            disabled={idx === rules.length - 1 || reorderMutation.isPending}
                            onClick={() => moveRule(idx, 1)}
                          />
                        </Tooltip>
                        <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(rule)} />
                        <Popconfirm
                          title={tx('确认删除该 Host 覆写规则？', 'Delete this host rule?')}
                          onConfirm={() => deleteMutation.mutate(rule.id)}
                        >
                          <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                        </Popconfirm>
                      </Space>
                    </div>

                    <Space size={[6, 6]} wrap>
                      {rule.sni && <Tag style={{ marginInlineEnd: 0 }}>SNI: {rule.sni}</Tag>}
                      {rule.hostHeader && <Tag style={{ marginInlineEnd: 0 }}>Host: {rule.hostHeader}</Tag>}
                      {rule.path && <Tag style={{ marginInlineEnd: 0 }}>Path: {rule.path}</Tag>}
                      {rule.alpn && <Tag style={{ marginInlineEnd: 0 }}>ALPN: {rule.alpn}</Tag>}
                      {rule.fingerprint && <Tag style={{ marginInlineEnd: 0 }}>FP: {rule.fingerprint}</Tag>}
                      {rule.allowInsecure === 'true' && (
                        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                          {tx('跳过证书校验', 'Allow Insecure')}
                        </Tag>
                      )}
                      {excludes.length > 0 && (
                        <Tag color="default" style={{ marginInlineEnd: 0 }}>
                          {tx('排除', 'Exclude')}: {excludes.join(', ')}
                        </Tag>
                      )}
                    </Space>
                  </div>
                );
              })}
            </Space>
          )}
        </Space>
      </Drawer>

      <Modal
        title={editing ? tx('编辑 Host 覆写规则', 'Edit Host Override Rule') : tx('新增 Host 覆写规则', 'Add Host Override Rule')}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={620}
      >
        <Form form={form} layout="vertical" onFinish={(v) => saveMutation.mutate(v)} style={{ marginTop: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12 }}>
            <Form.Item
              name="remark"
              label={tx('节点显示别名 (留空沿用入站备注)', 'Display Remark (blank = inbound remark)')}
            >
              <Input placeholder="例如: 香港-CF优选 / 广州中转" />
            </Form.Item>
            <Form.Item
              name="port"
              label={tx('覆写端口 (0=沿用)', 'Port (0 = inherit)')}
            >
              <InputNumber min={0} max={65535} style={{ width: '100%' }} />
            </Form.Item>
          </div>

          <Form.Item
            name="address"
            label={tx('连接地址 (支持域名/IPv4/IPv6，每行一个可展开多条节点)', 'Address(es) (domain/IPv4/IPv6, one per line)')}
            rules={[{ required: true, message: tx('请至少填写一个地址', 'Address is required') }]}
          >
            <Input.TextArea
              rows={3}
              className="mono"
              placeholder={'cdn.example.com\n104.16.132.229'}
            />
          </Form.Item>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="security" label={tx('传输安全覆写', 'Security Override')}>
              <Select
                options={[
                  { value: 'same', label: tx('保持入站原配置 (Same)', 'Inherit Inbound (Same)') },
                  { value: 'tls', label: 'TLS' },
                  { value: 'reality', label: 'REALITY' },
                  { value: 'none', label: 'None' },
                ]}
              />
            </Form.Item>
            <Form.Item name="sni" label={tx('SNI 覆写 (可选)', 'SNI Override (optional)')}>
              <Input placeholder="edge.example.com" />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="hostHeader" label={tx('Host 请求头覆写', 'Host Header Override')}>
              <Input placeholder="ws.example.com" />
            </Form.Item>
            <Form.Item name="path" label={tx('Path / ServiceName 覆写', 'Path / ServiceName Override')}>
              <Input placeholder="/ws" />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <Form.Item name="alpn" label="ALPN">
              <Input placeholder="h2,http/1.1" />
            </Form.Item>
            <Form.Item name="fingerprint" label={tx('uTLS 指纹', 'uTLS Fingerprint')}>
              <Select
                allowClear
                placeholder={tx('沿用入站', 'Inherit')}
                options={['chrome', 'firefox', 'safari', 'ios', 'edge', 'random', 'randomized'].map((fp) => ({
                  value: fp,
                  label: fp,
                }))}
              />
            </Form.Item>
            <Form.Item name="allowInsecure" label={tx('跳过证书验证', 'Allow Insecure')}>
              <Select
                options={[
                  { value: '', label: tx('沿用入站', 'Inherit') },
                  { value: 'true', label: tx('强制跳过 (true)', 'Force True') },
                  { value: 'false', label: tx('强制校验 (false)', 'Force False') },
                ]}
              />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'center' }}>
            <Form.Item name="excludeSubTypes" label={tx('排除指定订阅格式', 'Exclude From Formats')} style={{ marginBottom: 0 }}>
              <Select
                mode="multiple"
                allowClear
                placeholder={tx('默认所有格式均输出', 'Emit in all formats by default')}
                options={[
                  { value: 'raw', label: 'Raw / Base64' },
                  { value: 'clash', label: 'Clash / Mihomo' },
                  { value: 'singbox', label: 'sing-box JSON' },
                ]}
              />
            </Form.Item>
            <Form.Item name="enable" label={tx('启用', 'Enabled')} valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
          </div>
        </Form>
      </Modal>
    </>
  );
}
