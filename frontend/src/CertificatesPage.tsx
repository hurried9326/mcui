import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined, SafetyCertificateOutlined, SendOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, type ManagedCertificate, type NodeItem } from './api';
import { useI18n } from './i18n';

interface CreateValues {
  domains: string;
  challenge: 'dns-01' | 'http-01';
  cloudflareToken?: string;
  directory: 'production' | 'staging';
  email?: string;
  nodeIds: number[];
}

function formatDate(epochMs: number): string {
  return epochMs ? new Date(epochMs).toLocaleString() : '尚未签发';
}

function renderCertStatus(status: string): { label: string; color: string } {
  switch (status) {
    case 'active':
      return { label: '有效', color: 'success' };
    case 'error':
      return { label: '异常', color: 'error' };
    case 'pending':
      return { label: '签发中', color: 'processing' };
    default:
      return { label: status || '未知', color: 'default' };
  }
}

export default function CertificatesPage() {
  const { tx } = useI18n();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [deploying, setDeploying] = useState<ManagedCertificate | null>(null);
  const [deployNodeIds, setDeployNodeIds] = useState<number[]>([]);
  const [form] = Form.useForm<CreateValues>();
  const challenge = Form.useWatch('challenge', form) ?? 'dns-01';

  const { data: certificates = [], isLoading } = useQuery({
    queryKey: ['certificates'],
    queryFn: () => apiRequest<ManagedCertificate[]>('/api/certificates'),
    refetchInterval: 30_000,
  });
  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => apiRequest<NodeItem[]>('/api/nodes'),
  });
  const nodeOptions = useMemo(
    () => nodes.map((node) => ({ value: node.id, label: `${node.name}${node.online ? ' · 在线' : ' · 离线'}` })),
    [nodes],
  );

  const refresh = () => qc.invalidateQueries({ queryKey: ['certificates'] });
  const createMutation = useMutation({
    mutationFn: (values: CreateValues) => apiRequest<ManagedCertificate>('/api/certificates', {
      method: 'POST',
      body: JSON.stringify({
        ...values,
        domains: values.domains.split(/[\s,;]+/).map((domain) => domain.trim()).filter(Boolean),
      }),
    }),
    onSuccess: () => {
      setCreateOpen(false);
      form.resetFields();
      refresh();
      message.success('证书已签发并完成节点下发');
    },
    onError: (error: Error) => {
      refresh();
      message.error(error.message);
    },
  });
  const renewMutation = useMutation({
    mutationFn: (id: string) => apiRequest<ManagedCertificate>(`/api/certificates/${id}/renew`, { method: 'POST', body: '{}' }),
    onSuccess: () => { refresh(); message.success('证书续期并下发完成'); },
    onError: (error: Error) => { refresh(); message.error(error.message); },
  });
  const deployMutation = useMutation({
    mutationFn: () => apiRequest<ManagedCertificate>(`/api/certificates/${deploying?.id}/deploy`, {
      method: 'POST', body: JSON.stringify({ nodeIds: deployNodeIds }),
    }),
    onSuccess: () => { setDeploying(null); refresh(); message.success('证书已下发'); },
    onError: (error: Error) => { refresh(); message.error(error.message); },
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest<boolean>(`/api/certificates/${id}`, { method: 'DELETE' }),
    onSuccess: () => { refresh(); message.success('证书记录已删除'); },
    onError: (error: Error) => message.error(error.message),
  });

  const columns = [
    {
      title: '域名',
      dataIndex: 'domains',
      key: 'domains',
      width: 220,
      render: (domains: string[]) => (
        <Space orientation="vertical" size={2} style={{ maxWidth: 220 }}>
          {domains.map((domain) => (
            <Tooltip key={domain} title={domain}>
              <Typography.Text className="mono mcui-ellipsis" strong>
                {domain}
              </Typography.Text>
            </Tooltip>
          ))}
        </Space>
      ),
    },
    {
      title: '状态 / 到期时间',
      key: 'status',
      width: 230,
      render: (_: unknown, item: ManagedCertificate) => {
        const st = renderCertStatus(item.status);
        return (
          <Space orientation="vertical" size={2} style={{ maxWidth: 230 }}>
            <Space size={6} wrap={false}>
              <Tag color={st.color} style={{ marginInlineEnd: 0 }}>
                {st.label}
              </Tag>
              <Typography.Text type="secondary" className="mono mcui-nowrap" style={{ fontSize: 12 }}>
                {formatDate(item.notAfter)}
              </Typography.Text>
            </Space>
            {item.lastError && (
              <Tooltip title={item.lastError}>
                <Typography.Text type="danger" className="mcui-ellipsis" style={{ fontSize: 12 }}>
                  {item.lastError}
                </Typography.Text>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: '验证方式',
      dataIndex: 'challenge',
      key: 'challenge',
      width: 100,
      render: (value: string) => <Tag style={{ marginInlineEnd: 0 }}>{value.toUpperCase()}</Tag>,
    },
    {
      title: '已下发节点',
      key: 'nodes',
      width: 200,
      render: (_: unknown, item: ManagedCertificate) => {
        const paths = Object.keys(item.nodePaths ?? {});
        if (paths.length === 0) {
          return <Typography.Text type="secondary">尚未下发</Typography.Text>;
        }
        return (
          <Space size={[4, 4]} wrap>
            {paths.map((nodeId) => (
              <Tag key={nodeId} style={{ marginInlineEnd: 0 }}>
                {nodes.find((node) => String(node.id) === nodeId)?.name ?? `节点 ${nodeId}`}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 215,
      align: 'right' as const,
      render: (_: unknown, item: ManagedCertificate) => (
        <div className="mcui-table-actions" style={{ gap: 6 }}>
          <Button
            size="small"
            icon={<SendOutlined />}
            onClick={() => {
              setDeploying(item);
              setDeployNodeIds(item.nodeIds);
            }}
          >
            下发
          </Button>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={renewMutation.isPending && renewMutation.variables === item.id}
            onClick={() => renewMutation.mutate(item.id)}
          >
            续期
          </Button>
          <Popconfirm
            title="删除这张证书及 Master 上保存的密钥材料？"
            description="节点已部署的文件不会自动删除。"
            onConfirm={() => deleteMutation.mutate(item.id)}
          >
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={deleteMutation.isPending && deleteMutation.variables === item.id}
            >
              删除
            </Button>
          </Popconfirm>
        </div>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mcui-page-header">
        <div className="mcui-page-header-meta">
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            ACME 证书管理
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            集中签发、自动续期并通过加密隧道下发 TLS 证书至各代理节点
          </Typography.Text>
        </div>
        <div className="mcui-filter-bar">
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              form.setFieldsValue({ challenge: 'dns-01', directory: 'production', nodeIds: [] });
              setCreateOpen(true);
            }}
          >
            申请证书
          </Button>
        </div>
      </div>

      <Alert
        showIcon
        type="info"
        title={tx('ACME 证书集中签发、双栈 IP 证书与节点下发说明', 'ACME Certificates (Domain & Dual-Stack IP)')}
        description={
          <>
            {tx(
              'DNS-01 使用 Cloudflare API Token（至少需 Zone Read 与 DNS Edit，支持泛域名）；HTTP-01 要求 80 端口可达并将 ',
              'DNS-01 uses Cloudflare API Token (Zone Read + DNS Edit, supports wildcards); HTTP-01 requires port 80 forwarding ',
            )}
            <code>/.well-known/acme-challenge/</code>{' '}
            {tx(
              '转发到 Master，支持域名或公网 IPv4 / IPv6 双栈 IP 证书（Let’s Encrypt 短期 IP 证书约 6 天有效，到期前 48 小时自动续期；域名证书到期前 30 天自动续期）。',
              'to Master, supporting domains or public dual-stack IPv4/IPv6 short-lived certificates (auto-renews 48h before expiry for IP certs, 30 days for domains).',
            )}
          </>
        }
      />

      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <SafetyCertificateOutlined />
            <span>托管证书列表</span>
            <Tag>{certificates.length} 张</Tag>
          </Space>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={isLoading}
          dataSource={certificates}
          columns={columns}
          pagination={{ pageSize: 12, hideOnSinglePage: true }}
          scroll={{ x: 960 }}
          locale={{ emptyText: '暂无托管证书，点击右上角「申请证书」开始签发' }}
        />
      </Card>

      <Modal
        title="申请 ACME 证书"
        open={createOpen}
        confirmLoading={createMutation.isPending}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        okText="申请并下发"
        width={720}
      >
        <Form<CreateValues>
          form={form}
          layout="vertical"
          initialValues={{ challenge: 'dns-01', directory: 'production', nodeIds: [] }}
          onFinish={(values) => createMutation.mutate(values)}
        >
          <Form.Item
            name="domains"
            label={challenge === 'http-01' ? tx('域名或公网 IP（支持双栈 IPv4 + IPv6）', 'Domains or Public IPs (Dual-Stack IPv4 + IPv6)') : tx('域名', 'Domains')}
            rules={[{ required: true, message: tx('至少填写一个域名或公网 IP', 'At least one domain or public IP is required') }]}
            extra={
              challenge === 'http-01'
                ? tx(
                    '可用空格、逗号或换行分隔；可同时填写公网 IPv4 和 IPv6 签发双栈短期 IP 证书（不支持泛域名与私网 IP）。',
                    'Space, comma, or newline separated; supports public IPv4 + IPv6 dual-stack short-lived certs (no wildcards or private IPs).',
                  )
                : tx('可用空格、逗号或换行分隔；DNS-01 支持 *.example.com。', 'Space, comma, or newline separated; DNS-01 supports *.example.com.')
            }
          >
            <Input.TextArea
              rows={3}
              placeholder={challenge === 'http-01' ? 'node.example.com\n或双栈 IP:\n203.0.113.10\n2001:db8::10' : 'node.example.com\n*.example.com'}
            />
          </Form.Item>
          <div className="mcui-form-grid-2">
            <Form.Item name="challenge" label="验证方式" rules={[{ required: true }]}>
              <Select options={[{ value: 'dns-01', label: 'DNS-01 · Cloudflare' }, { value: 'http-01', label: 'HTTP-01' }]} />
            </Form.Item>
            <Form.Item name="directory" label="ACME 环境" rules={[{ required: true }]}>
              <Select options={[{ value: 'production', label: 'Let’s Encrypt 生产环境' }, { value: 'staging', label: 'Let’s Encrypt 测试环境' }]} />
            </Form.Item>
          </div>
          {challenge === 'dns-01' && <Form.Item name="cloudflareToken" label="Cloudflare API Token" rules={[{ required: true, whitespace: true, message: '请输入 Cloudflare Token' }]} extra="Token 仅在 Master 本地以受限权限保存，用于自动续期。">
            <Input.Password autoComplete="new-password" placeholder="Cloudflare API Token" />
          </Form.Item>}
          <Form.Item name="email" label="ACME 账户联系邮箱（可选）"><Input type="email" placeholder="admin@example.com" /></Form.Item>
          <Form.Item name="nodeIds" label="下发到节点" extra="节点可离线；上线并下发后才可以在该节点入站里选择此证书。">
            <Select mode="multiple" options={nodeOptions} placeholder="选择需要部署证书的节点" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`下发证书：${deploying?.domains.join(', ') ?? ''}`}
        open={Boolean(deploying)}
        confirmLoading={deployMutation.isPending}
        onCancel={() => setDeploying(null)}
        onOk={() => deployMutation.mutate()}
        okText="下发到所选节点"
      >
        <Typography.Paragraph>选择节点后会通过 Yamux 隧道传送证书。已在节点运行的 Xray / sing-box 会重启以加载证书。</Typography.Paragraph>
        <Select mode="multiple" style={{ width: '100%' }} value={deployNodeIds} options={nodeOptions} onChange={setDeployNodeIds} placeholder="选择节点" />
      </Modal>
    </Space>
  );
}
