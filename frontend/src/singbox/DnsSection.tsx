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
import { useI18n } from '../i18n';
import {
  getSingboxDnsPresets,
  getSingboxDnsServerTypes,
  getSingboxDnsStrategies,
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
  const { tx } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [form] = Form.useForm<DnsServerFormValues>();

  const dnsStrategies = getSingboxDnsStrategies(tx);
  const dnsServerTypes = getSingboxDnsServerTypes(tx);
  const dnsPresets = getSingboxDnsPresets(tx);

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
      message.error(tx(`DNS 服务器标签 "${tag}" 已存在`, `DNS server tag "${tag}" already exists`));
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
    message.success(
      editingIdx === null
        ? tx(`已添加 DNS 服务器 ${tag}`, `Added DNS server ${tag}`)
        : tx(`已更新 DNS 服务器 ${tag}`, `Updated DNS server ${tag}`),
    );
  };

  const columns: ColumnsType<SingboxDnsServer & { __idx: number }> = [
    {
      title: tx('标签 (tag)', 'Tag'),
      dataIndex: 'tag',
      width: 170,
      render: (tag) => (
        <Space size={6}>
          <Text strong className="mono">{tag}</Text>
          {template.dns.final === tag && <Tag color="gold">{tx('默认', 'Default')}</Tag>}
        </Space>
      ),
    },
    {
      title: tx('类型', 'Type'),
      width: 110,
      render: (_, row) => <Tag color="blue">{row.type || 'legacy'}</Tag>,
    },
    {
      title: tx('服务器地址', 'Server Address'),
      render: (_, row) => (
        <Text className="mono" style={{ fontSize: 12.5 }}>
          {row.server || row.address || (row.type === 'local' ? tx('系统本地解析', 'System Local Resolver') : '-')}
          {row.server_port ? `:${row.server_port}` : ''}
        </Text>
      ),
    },
    {
      title: tx('出站 (detour)', 'Outbound (detour)'),
      width: 130,
      render: (_, row) => (row.detour ? <Tag>{row.detour}</Tag> : <Text type="secondary">{tx('直连', 'Direct')}</Text>),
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
              setEditingIdx(row.__idx);
              setModalOpen(true);
            }}
          >
            {tx('编辑', 'Edit')}
          </Button>
          <Popconfirm
            title={tx(`确认删除 DNS 服务器 "${row.tag}"？`, `Delete DNS server "${row.tag}"?`)}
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
        title={tx(
          '配置 sing-box 顶层 DNS 服务器与解析策略；如需更细粒度的 DNS 分流规则 (dns.rules)，可在「高级 JSON」的 dns 区块直接微调。',
          'Configure top-level sing-box DNS servers and resolution strategy. For granular DNS routing rules (dns.rules), edit the dns section directly in Advanced JSON.',
        )}
      />

      <div className="mcui-sub-card">
        <Space wrap size="middle" style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap size="middle">
            <Space size={6}>
              <Text strong>{tx('默认 DNS (dns.final)：', 'Default DNS (dns.final):')}</Text>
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
              <Text strong>{tx('解析策略 (strategy)：', 'Resolution Strategy (strategy):')}</Text>
              <Select
                style={{ minWidth: 190 }}
                value={template.dns.strategy || ''}
                options={dnsStrategies}
                onChange={(v) =>
                  mutateTemplate((draft) => {
                    if (v) draft.dns.strategy = v;
                    else delete draft.dns.strategy;
                  })
                }
              />
            </Space>
            <Space size={6}>
              <Text type="secondary">{tx('禁用缓存：', 'Disable Cache:')}</Text>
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
              {tx('添加 DNS 服务器', 'Add DNS Server')}
            </Button>
            <Dropdown
              menu={{
                items: dnsPresets.map((p, i) => ({ key: String(i), label: p.label })),
                onClick: ({ key }) => {
                  const preset = dnsPresets[Number(key)];
                  if (!preset) return;
                  mutateTemplate((draft) => {
                    draft.dns = JSON.parse(JSON.stringify(preset.config));
                  });
                  message.success(tx(`已应用 DNS 预设：${preset.label}`, `Applied DNS preset: ${preset.label}`));
                },
              }}
            >
              <Button>{tx('应用 DNS 预设', 'Apply DNS Preset')}</Button>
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
        locale={{ emptyText: <Empty description={tx('暂无 DNS 服务器', 'No DNS servers configured')} /> }}
      />

      <Modal
        open={modalOpen}
        title={
          editingIdx === null
            ? tx('添加 DNS 服务器', 'Add DNS Server')
            : tx(`编辑 DNS 服务器: ${servers[editingIdx]?.tag || ''}`, `Edit DNS Server: ${servers[editingIdx]?.tag || ''}`)
        }
        width={560}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSave()}
        okText={tx('保存', 'Save')}
        cancelText={tx('取消', 'Cancel')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" size="small">
          <div className="mcui-form-grid-2">
            <Form.Item name="tag" label={tx('标签 (tag)', 'Tag (tag)')} rules={[{ required: true, whitespace: true }]}>
              <Input placeholder={tx('例如 cf-doh', 'e.g. cf-doh')} />
            </Form.Item>
            <Form.Item name="type" label={tx('类型 (type)', 'Type (type)')} rules={[{ required: true }]}>
              <Select options={dnsServerTypes} />
            </Form.Item>
          </div>
          {!['local', 'fakeip', 'dhcp'].includes(serverType) && (
            <div className="mcui-form-grid-2">
              <Form.Item name="server" label={tx('服务器地址 (server)', 'Server Address (server)')}>
                <Input placeholder={tx('1.1.1.1 或 dns.google', '1.1.1.1 or dns.google')} />
              </Form.Item>
              <Form.Item name="server_port" label={tx('端口 (server_port，可选)', 'Port (server_port, optional)')}>
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
            </div>
          )}
          <Form.Item name="detour" label={tx('经由出站 (detour，可选)', 'Via Outbound (detour, optional)')}>
            <Select
              allowClear
              placeholder={tx('留空则直连', 'Leave blank for direct')}
              options={targetTags.map((t) => ({ value: t, label: t }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
