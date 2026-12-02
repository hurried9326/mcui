import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Dropdown,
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
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useState } from 'react';
import {
  SINGBOX_DNS_PRESETS,
  SINGBOX_DNS_SERVER_TYPES,
  SINGBOX_DNS_STRATEGIES,
} from './constants';
import { getAllTargetTags } from './templateHelpers';
import type { SingboxDnsServer, SingboxTemplateState } from './types';

const { Text } = Typography;

export interface SingboxDnsSectionProps {
  template: SingboxTemplateState;
  mutateTemplate: (mutator: (draft: SingboxTemplateState) => void) => void;
}

interface DnsServerFormValues {
  tag: string;
  type: string;
  server?: string;
  server_port?: number;
  detour?: string;
}

export default function SingboxDnsSection({ template, mutateTemplate }: SingboxDnsSectionProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [form] = Form.useForm<DnsServerFormValues>();

  const serverType = Form.useWatch('type', form) || 'udp';
  const servers = template.dns.servers || [];
  const targetTags = getAllTargetTags(template);

  useEffect(() => {
    if (!modalOpen) return;
    const srv = editingIdx !== null ? servers[editingIdx] : null;
    form.resetFields();
    if (!srv) {
      form.setFieldsValue({
        tag: `dns-${servers.length + 1}`,
        type: 'udp',
        server: '1.1.1.1',
        server_port: 53,
      });
      return;
    }
    form.setFieldsValue({
      tag: srv.tag || '',
      type: srv.type || 'udp',
      server: srv.server || srv.address || '',
      server_port: srv.server_port,
      detour: srv.detour,
    });
  }, [modalOpen, editingIdx, servers, form]);

  const handleSave = async () => {
    const vals = await form.validateFields();
    const tag = vals.tag.trim();
    const originalTag = editingIdx !== null ? servers[editingIdx]?.tag : undefined;
    if (tag !== originalTag && servers.some((s) => s.tag === tag)) {
      message.error(`DNS 服务器标签 "${tag}" 已存在`);
      return;
    }
    const next: SingboxDnsServer = {
      tag,
      type: vals.type,
      ...(vals.server?.trim() ? { server: vals.server.trim() } : {}),
      ...(vals.server_port ? { server_port: vals.server_port } : {}),
      ...(vals.detour ? { detour: vals.detour } : {}),
    };
    mutateTemplate((draft) => {
      if (!draft.dns.servers) draft.dns.servers = [];
      if (editingIdx === null) draft.dns.servers.push(next);
      else {
        draft.dns.servers[editingIdx] = next;
        if (originalTag && originalTag !== tag && draft.dns.final === originalTag) {
          draft.dns.final = tag;
        }
      }
    });
    setModalOpen(false);
    message.success(editingIdx === null ? `已添加 DNS 服务器 ${tag}` : `已更新 DNS 服务器 ${tag}`);
  };

  const columns: ColumnsType<SingboxDnsServer & { __idx: number }> = [
    {
      title: '标签 (tag)',
      dataIndex: 'tag',
      width: 170,
      render: (tag) => (
        <Space size={6}>
          <Text strong className="mono">{tag}</Text>
          {template.dns.final === tag && <Tag color="gold">默认</Tag>}
        </Space>
      ),
    },
    {
      title: '类型',
      width: 110,
      render: (_, row) => <Tag color="blue">{row.type || 'legacy'}</Tag>,
    },
    {
      title: '服务器地址',
      render: (_, row) => (
        <Text className="mono" style={{ fontSize: 12.5 }}>
          {row.server || row.address || (row.type === 'local' ? '系统本地解析' : '-')}
          {row.server_port ? `:${row.server_port}` : ''}
        </Text>
      ),
    },
    {
      title: '出站 (detour)',
      width: 130,
      render: (_, row) => (row.detour ? <Tag>{row.detour}</Tag> : <Text type="secondary">直连</Text>),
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
              setEditingIdx(row.__idx);
              setModalOpen(true);
            }}
          >
            编辑
          </Button>
          <Popconfirm
            title={`确认删除 DNS 服务器 "${row.tag}"？`}
            onConfirm={() =>
              mutateTemplate((draft) => {
                draft.dns.servers = (draft.dns.servers || []).filter((_, i) => i !== row.__idx);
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
      <Alert
        type="info"
        showIcon
        title="配置 sing-box 顶层 DNS 服务器与解析策略；如需更细粒度的 DNS 分流规则 (dns.rules)，可在「高级 JSON」的 dns 区块直接微调。"
      />

      <div className="mcui-sub-card">
        <Space wrap size="middle" style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap size="middle">
            <Space size={6}>
              <Text strong>默认 DNS (dns.final)：</Text>
              <Select
                allowClear
                style={{ minWidth: 160 }}
                value={template.dns.final}
                options={servers.map((s) => ({ value: s.tag, label: s.tag }))}
                onChange={(v) =>
                  mutateTemplate((draft) => {
                    if (v) draft.dns.final = v;
                    else delete draft.dns.final;
                  })
                }
              />
            </Space>
            <Space size={6}>
              <Text strong>解析策略 (strategy)：</Text>
              <Select
                style={{ minWidth: 190 }}
                value={template.dns.strategy || ''}
                options={SINGBOX_DNS_STRATEGIES}
                onChange={(v) =>
                  mutateTemplate((draft) => {
                    if (v) draft.dns.strategy = v;
                    else delete draft.dns.strategy;
                  })
                }
              />
            </Space>
            <Space size={6}>
              <Text type="secondary">禁用缓存：</Text>
              <Switch
                size="small"
                checked={Boolean(template.dns.disable_cache)}
                onChange={(checked) =>
                  mutateTemplate((draft) => {
                    if (checked) draft.dns.disable_cache = true;
                    else delete draft.dns.disable_cache;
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
                setEditingIdx(null);
                setModalOpen(true);
              }}
            >
              添加 DNS 服务器
            </Button>
            <Dropdown
              menu={{
                items: SINGBOX_DNS_PRESETS.map((p, i) => ({ key: String(i), label: p.label })),
                onClick: ({ key }) => {
                  const preset = SINGBOX_DNS_PRESETS[Number(key)];
                  if (!preset) return;
                  mutateTemplate((draft) => {
                    draft.dns = JSON.parse(JSON.stringify(preset.config));
                  });
                  message.success(`已应用 DNS 预设：${preset.label}`);
                },
              }}
            >
              <Button>应用 DNS 预设</Button>
            </Dropdown>
          </Space>
        </Space>
      </div>

      <Table
        rowKey="__idx"
        size="small"
        scroll={{ x: 640 }}
        pagination={false}
        columns={columns}
        dataSource={servers.map((s, idx) => ({ ...s, __idx: idx }))}
        locale={{ emptyText: <Empty description="暂无 DNS 服务器" /> }}
      />

      <Modal
        open={modalOpen}
        title={editingIdx === null ? '添加 DNS 服务器' : `编辑 DNS 服务器: ${servers[editingIdx]?.tag || ''}`}
        width={560}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSave()}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" size="small">
          <div className="mcui-form-grid-2">
            <Form.Item name="tag" label="标签 (tag)" rules={[{ required: true, whitespace: true }]}>
              <Input placeholder="例如 cf-doh" />
            </Form.Item>
            <Form.Item name="type" label="类型 (type)" rules={[{ required: true }]}>
              <Select options={SINGBOX_DNS_SERVER_TYPES} />
            </Form.Item>
          </div>
          {!['local', 'fakeip', 'dhcp'].includes(serverType) && (
            <div className="mcui-form-grid-2">
              <Form.Item name="server" label="服务器地址 (server)">
                <Input placeholder="1.1.1.1 或 dns.google" />
              </Form.Item>
              <Form.Item name="server_port" label="端口 (server_port，可选)">
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
            </div>
          )}
          <Form.Item name="detour" label="经由出站 (detour，可选)">
            <Select
              allowClear
              placeholder="留空则直连"
              options={targetTags.map((t) => ({ value: t, label: t }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
