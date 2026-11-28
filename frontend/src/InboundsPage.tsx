import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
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
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  ClusterOutlined,
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiRequest, formatBytes, type InboundItem, type NodeItem, type ProtocolType } from './api';

interface InboundFormValues {
  nodeId: number;
  remark: string;
  protocol: ProtocolType;
  listen: string;
  port: number;
  enable: boolean;
  network: 'tcp' | 'ws' | 'grpc' | 'xhttp';
  security: 'none' | 'reality' | 'tls';
  ssMethod?: string;
  ssPassword?: string;
  vlessDecryption?: string;
  vlessEncryption?: string;
  wsPath?: string;
  wsHost?: string;
  grpcServiceName?: string;
  xhttpPath?: string;
  tlsServerName?: string;
  tlsCertFile?: string;
  tlsKeyFile?: string;
  realityDest?: string;
  realityServerName?: string;
  realityPrivateKey?: string;
  realityPublicKey?: string;
  realityShortIds?: string[];
  realityShow?: boolean;
  realityFingerprint?: string;
  realityMaxTimeDiff?: number;
  realitySpiderX?: string;
}

interface NodeFilterOption {
  value: number;
  label: string;
  searchText: string;
  online: boolean;
  host?: string;
  isAll: boolean;
  count: number;
}

export default function InboundsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [keyword, setKeyword] = useState('');
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InboundItem | null>(null);
  const [form] = Form.useForm<InboundFormValues>();

  const protocol = Form.useWatch('protocol', form) ?? 'vless';
  const network = Form.useWatch('network', form) ?? 'tcp';
  const security = Form.useWatch('security', form) ?? 'reality';
  const ssMethod = Form.useWatch('ssMethod', form);

  const filterNode = useMemo(() => {
    const raw = Number(searchParams.get('node') || '0');
    return Number.isInteger(raw) && raw > 0 ? raw : 0;
  }, [searchParams]);

  const updateFilterNode = (nextNodeId: number) => {
    const next = new URLSearchParams(searchParams);
    if (nextNodeId > 0) {
      next.set('node', String(nextNodeId));
    } else {
      next.delete('node');
    }
    setSearchParams(next);
  };

  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => apiRequest<NodeItem[]>('/api/nodes'),
  });

  const { data: inbounds = [], isLoading } = useQuery({
    queryKey: ['inbounds'],
    queryFn: () => apiRequest<InboundItem[]>('/api/inbounds'),
    refetchInterval: 5000,
  });

  const xrayReadyNodes = useMemo(
    () => nodes.filter((n) => n.cores?.some((c) => c.coreType === 'xray' && c.installed)),
    [nodes],
  );

  const inboundCountByNode = useMemo(() => {
    const counts = new Map<number, number>();
    for (const ib of inbounds) {
      counts.set(ib.nodeId, (counts.get(ib.nodeId) ?? 0) + 1);
    }
    return counts;
  }, [inbounds]);

  const nodeFilterOptions = useMemo<NodeFilterOption[]>(() => {
    const opts: NodeFilterOption[] = [
      {
        value: 0,
        label: `全部节点 (${inbounds.length})`,
        searchText: '全部节点 all',
        online: true,
        isAll: true,
        count: inbounds.length,
      },
      ...nodes.map((n) => ({
        value: n.id,
        label: n.name,
        searchText: `${n.name} ${n.publicHost || ''} ${n.publicIpv4 || ''} ${n.remark || ''}`.toLowerCase(),
        online: n.online,
        host: n.publicHost || n.publicIpv4 || '',
        isAll: false,
        count: inboundCountByNode.get(n.id) ?? 0,
      })),
    ];
    if (filterNode > 0 && !nodes.some((n) => n.id === filterNode)) {
      opts.push({
        value: filterNode,
        label: `节点 #${filterNode}`,
        searchText: String(filterNode),
        online: false,
        isAll: false,
        count: inboundCountByNode.get(filterNode) ?? 0,
      });
    }
    return opts;
  }, [nodes, inbounds.length, inboundCountByNode, filterNode]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return inbounds.filter((ib) => {
      if (filterNode !== 0 && ib.nodeId !== filterNode) return false;
      if (protocolFilter !== 'all' && ib.protocol !== protocolFilter) return false;
      if (!q) return true;
      return (
        ib.remark.toLowerCase().includes(q) ||
        (ib.nodeName || '').toLowerCase().includes(q) ||
        String(ib.port).includes(q) ||
        ib.protocol.toLowerCase().includes(q)
      );
    });
  }, [inbounds, filterNode, protocolFilter, keyword]);

  const saveMutation = useMutation({
    mutationFn: async (v: InboundFormValues) => {
      const settings: Record<string, unknown> = {};
      if (v.protocol === 'vless') {
        settings.decryption = v.vlessDecryption || 'none';
        settings.encryption = v.vlessEncryption || 'none';
      } else if (v.protocol === 'shadowsocks') {
        settings.method = v.ssMethod || '2022-blake3-aes-128-gcm';
        settings.network = 'tcp,udp';
        if (v.ssMethod?.startsWith('2022-blake3-') && v.ssPassword) settings.password = v.ssPassword;
      }

      const streamSettings: Record<string, unknown> = {
        network: v.network,
        security: v.protocol === 'shadowsocks' ? 'none' : v.security,
      };
      if (v.network === 'ws') {
        streamSettings.wsSettings = {
          path: v.wsPath || '/',
          headers: v.wsHost ? { Host: v.wsHost } : {},
        };
      } else if (v.network === 'grpc') {
        streamSettings.grpcSettings = { serviceName: v.grpcServiceName || 'grpc' };
      } else if (v.network === 'xhttp') {
        streamSettings.xhttpSettings = { path: v.xhttpPath || '/' };
      }

      if (streamSettings.security === 'reality') {
        const sni = v.realityServerName || 'www.microsoft.com';
        streamSettings.realitySettings = {
          show: v.realityShow ?? false,
          dest: v.realityDest || `${sni}:443`,
          xver: 0,
          serverNames: [sni],
          privateKey: v.realityPrivateKey || '',
          publicKey: v.realityPublicKey || '',
          shortIds: v.realityShortIds?.length ? v.realityShortIds : [''],
          fingerprint: v.realityFingerprint || 'chrome',
          maxTimeDiff: v.realityMaxTimeDiff ?? 0,
          spiderX: v.realitySpiderX || '/',
        };
      } else if (streamSettings.security === 'tls') {
        streamSettings.tlsSettings = {
          serverName: v.tlsServerName || '',
          certificates:
            v.tlsCertFile && v.tlsKeyFile
              ? [{ certificateFile: v.tlsCertFile, keyFile: v.tlsKeyFile }]
              : [],
        };
      }

      const payload = {
        nodeId: v.nodeId,
        coreType: 'xray',
        remark: v.remark,
        enable: v.enable,
        listen: v.listen || '0.0.0.0',
        port: v.port,
        protocol: v.protocol,
        settings,
        streamSettings,
      };

      if (editing) {
        return apiRequest(`/api/inbounds/${editing.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      }
      return apiRequest('/api/inbounds', { method: 'POST', body: JSON.stringify(payload) });
    },
    onSuccess: () => {
      setModalOpen(false);
      setEditing(null);
      qc.invalidateQueries({ queryKey: ['inbounds'] });
      qc.invalidateQueries({ queryKey: ['nodes'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
      message.success(editing ? '入站已更新并下发' : '入站已创建并启动 Xray');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiRequest(`/api/inbounds/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inbounds'] });
      qc.invalidateQueries({ queryKey: ['clients'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
      message.success('入站已删除');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const fillRealityKeys = async () => {
    try {
      const pairs = await Promise.all(Array.from({ length: 4 }, () => apiRequest<{ privateKey: string; publicKey: string; shortId: string }>(
        '/api/xray/reality-keys',
        { method: 'POST' },
      )));
      const kp = pairs[0];
      form.setFieldsValue({
        realityPrivateKey: kp.privateKey,
        realityPublicKey: kp.publicKey,
        realityShortIds: pairs.map((pair) => pair.shortId),
      });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '生成密钥失败');
    }
  };

  const fillVlessEncryption = async () => {
    try {
      const keys = await apiRequest<{ decryption: string; encryption: string }>('/api/xray/vless-encryption', { method: 'POST' });
      form.setFieldsValue({ vlessDecryption: keys.decryption, vlessEncryption: keys.encryption });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '生成 VLESS 加密参数失败');
    }
  };

  const fillSS2022Password = async () => {
    const method = form.getFieldValue('ssMethod');
    if (!method?.startsWith('2022-blake3-')) return;
    try {
      const result = await apiRequest<{ password: string }>('/api/xray/shadowsocks-2022-key', {
        method: 'POST', body: JSON.stringify({ method }),
      });
      if (form.getFieldValue('ssMethod') === method) form.setFieldsValue({ ssPassword: result.password });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '生成密钥失败');
    }
  };

  const openCreate = async () => {
    setEditing(null);
    form.resetFields();
    const defaultNode =
      filterNode > 0 && xrayReadyNodes.some((n) => n.id === filterNode) ? filterNode : xrayReadyNodes[0]?.id;
    form.setFieldsValue({
      nodeId: defaultNode,
      protocol: 'vless',
      listen: '0.0.0.0',
      port: Math.floor(10000 + Math.random() * 45000),
      enable: true,
      network: 'tcp',
      security: 'reality',
      realityDest: 'www.microsoft.com:443',
      realityServerName: 'www.microsoft.com',
      realityShow: false,
      realityFingerprint: 'chrome',
      realityMaxTimeDiff: 0,
      realitySpiderX: '/',
      vlessDecryption: 'none',
      vlessEncryption: 'none',
      ssMethod: 'chacha20-ietf-poly1305',
    });
    setModalOpen(true);
    await fillRealityKeys();
  };

  const openEdit = (ib: InboundItem) => {
    setEditing(ib);
    form.resetFields();
    let stream: Record<string, any> = {};
    let settings: Record<string, any> = {};
    try {
      stream = JSON.parse(ib.streamSettings || '{}');
      settings = JSON.parse(ib.settings || '{}');
    } catch {
      // ignore malformed historical json
    }
    const r = stream.realitySettings || {};
    const tls = stream.tlsSettings || {};
    const cert = (tls.certificates && tls.certificates[0]) || {};
    form.setFieldsValue({
      nodeId: ib.nodeId,
      remark: ib.remark,
      protocol: ib.protocol,
      listen: ib.listen,
      port: ib.port,
      enable: ib.enable,
      network: stream.network || 'tcp',
      security: stream.security || 'none',
      ssMethod: settings.method || 'chacha20-ietf-poly1305',
      ssPassword: settings.password || '',
      vlessDecryption: settings.decryption || 'none',
      vlessEncryption: settings.encryption || 'none',
      wsPath: stream.wsSettings?.path,
      wsHost: stream.wsSettings?.headers?.Host,
      grpcServiceName: stream.grpcSettings?.serviceName,
      xhttpPath: stream.xhttpSettings?.path,
      tlsServerName: tls.serverName,
      tlsCertFile: cert.certificateFile,
      tlsKeyFile: cert.keyFile,
      realityDest: r.dest,
      realityServerName: r.serverNames?.[0],
      realityPrivateKey: r.privateKey,
      realityPublicKey: r.publicKey,
      realityShortIds: r.shortIds || (r.shortId ? [r.shortId] : []),
      realityShow: r.show ?? false,
      realityFingerprint: r.fingerprint || 'chrome',
      realityMaxTimeDiff: r.maxTimeDiff ?? 0,
      realitySpiderX: r.spiderX || '/',
    });
    setModalOpen(true);
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mcui-page-header">
        <div>
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            入站列表
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            按节点折叠筛选并集中编排 Xray 入站配置，变更自动同步至在线 Agent
          </Typography.Text>
        </div>

        <div className="mcui-filter-bar">
          <Select<number, NodeFilterOption>
            showSearch
            allowClear
            value={filterNode}
            onChange={(val) => updateFilterNode(val ?? 0)}
            onClear={() => updateFilterNode(0)}
            suffixIcon={<ClusterOutlined />}
            placeholder="筛选所属节点"
            style={{ minWidth: 230, maxWidth: 300 }}
            filterOption={(input, option) =>
              (option?.searchText ?? '').includes(input.trim().toLowerCase())
            }
            options={nodeFilterOptions}
            optionRender={(option) => {
              const data = option.data;
              return (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <Space size={8} style={{ minWidth: 0 }}>
                    {!data.isAll && (
                      <span className={`mcui-dot ${data.online ? 'mcui-dot-online' : 'mcui-dot-offline'}`} />
                    )}
                    <span style={{ fontWeight: data.isAll ? 600 : 500 }}>{data.label}</span>
                    {data.host && (
                      <Typography.Text type="secondary" className="mono" style={{ fontSize: 11.5 }}>
                        {data.host}
                      </Typography.Text>
                    )}
                  </Space>
                  <Tag style={{ marginInlineEnd: 0 }}>{data.count}</Tag>
                </div>
              );
            }}
          />

          <Select
            value={protocolFilter}
            onChange={setProtocolFilter}
            style={{ width: 136 }}
            options={[
              { label: '全部协议', value: 'all' },
              { label: 'VLESS', value: 'vless' },
              { label: 'Trojan', value: 'trojan' },
              { label: 'VMess', value: 'vmess' },
              { label: 'Shadowsocks', value: 'shadowsocks' },
            ]}
          />

          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索备注 / 端口"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 175 }}
          />

          <Button type="primary" icon={<PlusOutlined />} disabled={xrayReadyNodes.length === 0} onClick={openCreate}>
            新建入站
          </Button>
        </div>
      </div>

      {xrayReadyNodes.length === 0 && (
        <Alert
          type="warning"
          showIcon
          title="尚无已安装 Xray 内核的节点。请先在「节点与内核」页面点击节点安装 Xray，安装完成后即可创建入站。"
        />
      )}

      <Card className="mcui-card" size="small">
        <Table
          rowKey="id"
          size="small"
          loading={isLoading}
          dataSource={filtered}
          scroll={{ x: 820 }}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          columns={[
            {
              title: '状态',
              width: 72,
              render: (_, r) => <Tag color={r.enable ? 'success' : 'default'}>{r.enable ? '启用' : '停用'}</Tag>,
            },
            {
              title: '所属节点',
              dataIndex: 'nodeName',
              render: (v, r) => (
                <Button
                  type="link"
                  size="small"
                  style={{ paddingInline: 0 }}
                  onClick={() => navigate(`/nodes/${r.nodeId}`)}
                >
                  {v || `#${r.nodeId}`}
                </Button>
              ),
            },
            {
              title: '备注',
              dataIndex: 'remark',
              ellipsis: true,
              render: (v) => <span style={{ fontWeight: 600 }}>{v}</span>,
            },
            {
              title: '内核 / 协议',
              render: (_, r) => {
                let sec = 'none';
                let net = 'tcp';
                try {
                  const st = JSON.parse(r.streamSettings || '{}');
                  sec = st.security || 'none';
                  net = st.network || 'tcp';
                } catch {
                  // ignore
                }
                return (
                  <Space size={4} wrap>
                    <Tag>{r.coreType.toUpperCase()}</Tag>
                    <Tag color="geekblue">{r.protocol.toUpperCase()}</Tag>
                    <Tag>{net}</Tag>
                    {sec !== 'none' && <Tag color="purple">{sec.toUpperCase()}</Tag>}
                  </Space>
                );
              },
            },
            {
              title: '监听端口',
              render: (_, r) => (
                <span className="mono" style={{ fontSize: 12.5 }}>
                  {r.listen}:{r.port}
                </span>
              ),
            },
            {
              title: '绑定客户数',
              dataIndex: 'clientCount',
              width: 96,
              render: (v) => <Tag>{v ?? 0} 人</Tag>,
            },
            {
              title: '累计流量',
              render: (_, r) => (
                <span className="mono" style={{ fontSize: 12.5 }}>
                  ↑ {formatBytes(r.up)} / ↓ {formatBytes(r.down)}
                </span>
              ),
            },
            {
              title: '操作',
              width: 96,
              align: 'right',
              render: (_, r) => (
                <Space size={2}>
                  <Tooltip title="编辑入站">
                    <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(r)} />
                  </Tooltip>
                  <Popconfirm title="确认删除此入站？" onConfirm={() => deleteMutation.mutate(r.id)}>
                    <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={editing ? '编辑入站' : '新建 Xray 入站'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={640}
      >
        <Form form={form} layout="vertical" onFinish={(v) => saveMutation.mutate(v)}>
          <div className="mcui-form-section">
            <div className="mcui-form-grid-2">
              <Form.Item name="nodeId" label="目标节点 (已装 Xray)" rules={[{ required: true }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  options={xrayReadyNodes.map((n) => ({
                    label: `${n.name} (${n.publicHost || n.publicIpv4 || '无地址'})`,
                    value: n.id,
                  }))}
                />
              </Form.Item>
              <Form.Item name="remark" label="入站备注" rules={[{ required: true, message: '请输入备注' }]}>
                <Input placeholder="例如: HK-Reality-主力" />
              </Form.Item>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 84px', gap: 12 }}>
              <Form.Item name="protocol" label="协议" rules={[{ required: true }]}>
                <Select
                  options={[
                    { label: 'VLESS', value: 'vless' },
                    { label: 'Trojan', value: 'trojan' },
                    { label: 'VMess', value: 'vmess' },
                    { label: 'Shadowsocks', value: 'shadowsocks' },
                  ]}
                />
              </Form.Item>
              <Form.Item name="listen" label="监听 IP">
                <Input placeholder="0.0.0.0" />
              </Form.Item>
              <Form.Item name="port" label="端口" rules={[{ required: true }]}>
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item name="enable" label="启用" valuePropName="checked">
                <Switch />
              </Form.Item>
            </div>
          </div>

          {protocol === 'shadowsocks' ? (
            <><Form.Item name="ssMethod" label="加密方式">
              <Select
                onChange={() => form.setFieldValue('ssPassword', '')}
                options={[
                  { label: 'chacha20-ietf-poly1305', value: 'chacha20-ietf-poly1305' },
                  { label: 'aes-256-gcm', value: 'aes-256-gcm' },
                  { label: 'aes-128-gcm', value: 'aes-128-gcm' },
                  { label: '2022-blake3-aes-128-gcm', value: '2022-blake3-aes-128-gcm' },
                  { label: '2022-blake3-aes-256-gcm', value: '2022-blake3-aes-256-gcm' },
                  { label: '2022-blake3-chacha20-poly1305', value: '2022-blake3-chacha20-poly1305' },
                ]}
              />
            </Form.Item>
            {ssMethod?.startsWith('2022-blake3-') && (
              <Form.Item name="ssPassword" label="入站密钥（Base64）" extra={`留空时保留已有密钥；新建或切换方法时自动生成。密钥需为 ${ssMethod === '2022-blake3-aes-128-gcm' ? '16' : '32'} 字节，修改后需更新此入站所有客户的订阅。`} rules={[{ validator: (_, value?: string) => {
                if (!value) return Promise.resolve();
                try {
                  const decoded = atob(value);
                  if (decoded.length === (ssMethod === '2022-blake3-aes-128-gcm' ? 16 : 32) && btoa(decoded) === value) return Promise.resolve();
                } catch { /* invalid Base64 */ }
                return Promise.reject(new Error(`请输入标准 Base64 编码的 ${ssMethod === '2022-blake3-aes-128-gcm' ? '16' : '32'} 字节密钥`));
              } }]}>
                <Input className="mono" placeholder="留空自动生成，或点击右侧按钮生成" addonAfter={<Button type="text" size="small" onClick={fillSS2022Password}>生成</Button>} />
              </Form.Item>
            )}
            {ssMethod === '2022-blake3-chacha20-poly1305' && (
              <Alert type="warning" showIcon title="SS 2022 ChaCha20 仅支持共享密钥单用户模式，无法区分或单独禁用客户及统计流量。" />
            )}</>
          ) : (
            <div className="mcui-form-grid-2">
              <Form.Item name="network" label="传输层 (Network)">
                <Select
                  options={[
                    { label: 'TCP (Raw)', value: 'tcp' },
                    { label: 'WebSocket (WS)', value: 'ws' },
                    { label: 'gRPC', value: 'grpc' },
                    { label: 'XHTTP (SplitHTTP)', value: 'xhttp' },
                  ]}
                />
              </Form.Item>
              <Form.Item name="security" label="安全层 (Security)">
                <Select
                  options={[
                    { label: 'REALITY (免证书推荐)', value: 'reality' },
                    { label: 'TLS', value: 'tls' },
                    { label: '无加密 (None)', value: 'none' },
                  ]}
                />
              </Form.Item>
            </div>
          )}

          {protocol === 'vless' && (
            <Card size="small" title="VLESS Encryption" extra={<Button size="small" onClick={fillVlessEncryption}>生成加密参数</Button>}>
              <Form.Item name="vlessDecryption" label="服务端解密参数 (decryption)" rules={[{ required: true }]}>
                <Input.TextArea autoSize placeholder="none" />
              </Form.Item>
              <Form.Item name="vlessEncryption" label="客户端加密参数 (encryption / enc)" dependencies={['vlessDecryption']} rules={[{ required: true }, ({ getFieldValue }) => ({ validator(_, value) {
                const decryption = getFieldValue('vlessDecryption');
                return (decryption === 'none') === (value === 'none') ? Promise.resolve() : Promise.reject(new Error('服务端和客户端参数必须同时启用或同时为 none'));
              } })]}>
                <Input.TextArea autoSize placeholder="none" />
              </Form.Item>
            </Card>
          )}

          {protocol !== 'shadowsocks' && network === 'ws' && (
            <div className="mcui-form-grid-2">
              <Form.Item name="wsPath" label="WebSocket Path">
                <Input placeholder="/ws" />
              </Form.Item>
              <Form.Item name="wsHost" label="Host Header">
                <Input placeholder="cdn.example.com" />
              </Form.Item>
            </div>
          )}

          {protocol !== 'shadowsocks' && network === 'grpc' && (
            <Form.Item name="grpcServiceName" label="gRPC ServiceName">
              <Input placeholder="grpc" />
            </Form.Item>
          )}

          {protocol !== 'shadowsocks' && network === 'xhttp' && (
            <Form.Item name="xhttpPath" label="XHTTP Path">
              <Input placeholder="/xhttp" />
            </Form.Item>
          )}

          {protocol !== 'shadowsocks' && security === 'reality' && (
            <Card
              size="small"
              title="REALITY 参数"
              extra={
                <Button size="small" icon={<KeyOutlined />} onClick={fillRealityKeys}>
                  重新生成密钥对
                </Button>
              }
            >
              <div className="mcui-form-grid-2">
                <Form.Item name="realityDest" label="回落目标 (Dest)" rules={[{ required: true }]}>
                  <Input placeholder="www.microsoft.com:443" />
                </Form.Item>
                <Form.Item name="realityServerName" label="伪装域名 (SNI)" rules={[{ required: true }]}>
                  <Input placeholder="www.microsoft.com" />
                </Form.Item>
              </div>
              <Form.Item name="realityPrivateKey" label="私钥 (PrivateKey)" rules={[{ required: true }]}>
                <Input className="mono" />
              </Form.Item>
                <Form.Item name="realityPublicKey" label="公钥 (PublicKey — 下发给订阅)" rules={[{ required: true }]}>
                  <Input className="mono" />
                </Form.Item>
                <Form.Item name="realityShortIds" label="Short IDs（输入后按回车，可添加多个）" rules={[{ validator: (_, ids: string[] = []) => ids.every((id) => /^(?:[0-9a-fA-F]{2}){0,8}$/.test(id)) ? Promise.resolve() : Promise.reject(new Error('每个 Short ID 必须是 2 至 16 位偶数长度的十六进制字符')) }]}>
                  <Select mode="tags" tokenSeparators={[',', ' ']} />
                </Form.Item>
              <div className="mcui-form-grid-2">
                <Form.Item name="realityFingerprint" label="uTLS 指纹（客户端）">
                  <Select options={['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized'].map((value) => ({ value, label: value }))} />
                </Form.Item>
                <Form.Item name="realityMaxTimeDiff" label="最大时间差（毫秒，0 为不限制）">
                  <InputNumber min={0} precision={0} style={{ width: '100%' }} />
                </Form.Item>
                <Form.Item name="realitySpiderX" label="SpiderX（客户端）" rules={[{ pattern: /^\//, message: '路径须以 / 开头' }]}>
                  <Input placeholder="/" />
                </Form.Item>
                <Form.Item name="realityShow" label="Show（调试日志）" valuePropName="checked">
                  <Switch />
                </Form.Item>
              </div>
            </Card>
          )}

          {protocol !== 'shadowsocks' && security === 'tls' && (
            <Card size="small" title="TLS 证书配置 (节点本地路径)">
              <Form.Item name="tlsServerName" label="SNI 域名">
                <Input placeholder="node.example.com" />
              </Form.Item>
              <div className="mcui-form-grid-2">
                <Form.Item name="tlsCertFile" label="证书路径 (fullchain.pem)">
                  <Input placeholder="/etc/ssl/certs/node.pem" />
                </Form.Item>
                <Form.Item name="tlsKeyFile" label="私钥路径 (privkey.key)">
                  <Input placeholder="/etc/ssl/private/node.key" />
                </Form.Item>
              </div>
            </Card>
          )}
        </Form>
      </Modal>
    </Space>
  );
}
