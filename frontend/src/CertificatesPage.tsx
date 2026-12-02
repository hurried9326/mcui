import { useMemo, useState } from 'react';
import { Alert, Button, Card, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography, message } from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined, SafetyCertificateOutlined, SendOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, type ManagedCertificate, type NodeItem } from './api';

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

export default function CertificatesPage() {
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
      render: (domains: string[]) => <Space direction="vertical" size={2}>{domains.map((domain) => <Typography.Text key={domain}>{domain}</Typography.Text>)}</Space>,
    },
    {
      title: '状态 / 到期时间',
      key: 'status',
      render: (_: unknown, item: ManagedCertificate) => (
        <Space direction="vertical" size={2}>
          <Tag color={item.status === 'active' ? 'green' : item.status === 'error' ? 'red' : 'blue'}>{item.status}</Tag>
          <Typography.Text type="secondary">{formatDate(item.notAfter)}</Typography.Text>
          {item.lastError && <Typography.Text type="danger">{item.lastError}</Typography.Text>}
        </Space>
      ),
    },
    { title: '验证方式', dataIndex: 'challenge', key: 'challenge', render: (value: string) => value.toUpperCase() },
    {
      title: '已下发节点',
      key: 'nodes',
      render: (_: unknown, item: ManagedCertificate) => {
        const paths = Object.keys(item.nodePaths ?? {});
        return <Space wrap>{paths.map((nodeId) => <Tag key={nodeId}>{nodes.find((node) => String(node.id) === nodeId)?.name ?? `节点 ${nodeId}`}</Tag>)}</Space>;
      },
    },
    {
      title: '操作', key: 'actions',
      render: (_: unknown, item: ManagedCertificate) => (
        <Space wrap>
          <Button size="small" icon={<SendOutlined />} onClick={() => { setDeploying(item); setDeployNodeIds(item.nodeIds); }}>下发</Button>
          <Button size="small" icon={<ReloadOutlined />} loading={renewMutation.isPending && renewMutation.variables === item.id} onClick={() => renewMutation.mutate(item.id)}>立即续期</Button>
          <Popconfirm title="删除这张证书及 Master 上保存的密钥材料？" description="节点已部署的文件不会自动删除。" onConfirm={() => deleteMutation.mutate(item.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} loading={deleteMutation.isPending && deleteMutation.variables === item.id}>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Space direction="vertical" size={18} style={{ width: '100%' }}>
      <Alert
        showIcon
        type="info"
        message="ACME 证书集中签发、续期与节点下发"
        description={<>DNS-01 使用 Cloudflare API Token（至少需 Zone Read 与 DNS Edit）；HTTP-01 要求域名的 80 端口可访问，并将 <code>/.well-known/acme-challenge/</code> 转发到 Master。证书私钥和 DNS Token 保存在 Master 数据目录的受限权限文件中，通过 Yamux 隧道传输；在入站 TLS 配置中选择已下发的证书即可。续期会提前 30 天尝试，并重启节点上正在运行的 Xray / sing-box 以加载新证书。</>}
      />
      <Card
        title={<Space><SafetyCertificateOutlined />证书管理</Space>}
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => { form.setFieldsValue({ challenge: 'dns-01', directory: 'production', nodeIds: [] }); setCreateOpen(true); }}>申请证书</Button>}
      >
        <Table rowKey="id" loading={isLoading} dataSource={certificates} columns={columns} pagination={{ pageSize: 8 }} scroll={{ x: 900 }} />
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
          <Form.Item name="domains" label="域名" rules={[{ required: true, message: '至少填写一个域名' }]} extra="可用空格、逗号或换行分隔；DNS-01 支持 *.example.com。">
            <Input.TextArea rows={3} placeholder={'node.example.com\n*.example.com'} />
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
