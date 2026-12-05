import { useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  ApartmentOutlined,
  CloudUploadOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import {
  apiRequest,
  copyToClipboard,
  formatBytes,
  formatSpeed,
  formatUptime,
  type CoreType,
  type NodeItem,
  type NodeWithEnroll,
} from './api';
import CoreSlotCard from './CoreSlotCard';
import { NodeCoreSummary } from './CoreWidgets';
import { getCoreDescriptor, getInstalledCores, sortNodeCores } from './cores';

type StatusFilter = 'all' | 'online' | 'offline';

export default function NodesPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { nodeId } = useParams<{ nodeId?: string }>();

  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNode, setEditingNode] = useState<NodeItem | null>(null);
  const [enrollModal, setEnrollModal] = useState<{ nodeName: string; token: string } | null>(null);
  const [insecure, setInsecure] = useState(false);
  const [logsModal, setLogsModal] = useState<{
    open: boolean;
    coreType: CoreType;
    lines: string[];
    loading: boolean;
  }>({ open: false, coreType: 'xray', lines: [], loading: false });
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();

  const parsedNodeId = useMemo(() => {
    if (!nodeId) return null;
    const n = Number(nodeId);
    return Number.isInteger(n) && n > 0 ? n : -1;
  }, [nodeId]);
  const drawerOpen = parsedNodeId !== null;

  const { data: nodes = [], isLoading } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => apiRequest<NodeItem[]>('/api/nodes'),
    refetchInterval: 4000,
  });

  const activeNode = useMemo(
    () => (parsedNodeId && parsedNodeId > 0 ? nodes.find((n) => n.id === parsedNodeId) ?? null : null),
    [nodes, parsedNodeId],
  );
  const activeCoreSlots = useMemo(() => sortNodeCores(activeNode?.cores), [activeNode?.cores]);
  const installedCount = useMemo(() => getInstalledCores(activeNode).length, [activeNode]);

  const onlineCount = useMemo(() => nodes.filter((n) => n.online).length, [nodes]);
  const filteredNodes = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return nodes.filter((n) => {
      if (statusFilter === 'online' && !n.online) return false;
      if (statusFilter === 'offline' && n.online) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        (n.publicHost || '').toLowerCase().includes(q) ||
        (n.publicIpv4 || '').toLowerCase().includes(q) ||
        (n.hostname || '').toLowerCase().includes(q) ||
        (n.remark || '').toLowerCase().includes(q)
      );
    });
  }, [nodes, keyword, statusFilter]);

  const createMutation = useMutation({
    mutationFn: (values: { name: string; publicHost: string; remark: string }) =>
      apiRequest<NodeWithEnroll>('/api/nodes', { method: 'POST', body: JSON.stringify(values) }),
    onSuccess: (data) => {
      setCreateOpen(false);
      form.resetFields();
      qc.invalidateQueries({ queryKey: ['nodes'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
      setEnrollModal({ nodeName: data.node.name, token: data.enrollToken });
    },
    onError: (e: Error) => message.error(e.message),
  });

  const updateMutation = useMutation({
    mutationFn: (payload: { id: number; name: string; publicHost: string; remark: string }) =>
      apiRequest<NodeItem>(`/api/nodes/${payload.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      setEditingNode(null);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      message.success('节点信息已更新');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiRequest(`/api/nodes/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      navigate('/nodes', { replace: true });
      qc.invalidateQueries({ queryKey: ['nodes'] });
      qc.invalidateQueries({ queryKey: ['inbounds'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
      message.success('节点已删除');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const updateAgentMutation = useMutation({
    mutationFn: (id: number) => apiRequest<NodeItem>(`/api/nodes/${id}/agent/update`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nodes'] });
      message.success('Agent 更新指令已下发，节点将在数秒内自动重启并重连');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const rotateToken = async (node: NodeItem) => {
    try {
      const res = await apiRequest<{ enrollToken: string }>(`/api/nodes/${node.id}/enroll-token`, { method: 'POST' });
      setEnrollModal({ nodeName: node.name, token: res.enrollToken });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '生成令牌失败');
    }
  };

  const openLogs = async (targetId: number, coreType: CoreType) => {
    setLogsModal({ open: true, coreType, lines: [], loading: true });
    try {
      const lines = await apiRequest<string[]>(
        `/api/nodes/${targetId}/cores/${encodeURIComponent(coreType)}/logs?lines=200`,
      );
      setLogsModal({ open: true, coreType, lines: lines ?? [], loading: false });
    } catch (e) {
      setLogsModal((prev) => ({ ...prev, loading: false }));
      message.error(e instanceof Error ? e.message : '读取日志失败');
    }
  };

  const buildAgentCmd = (action: 'install' | 'update' | 'uninstall', token: string) => {
    const origin = window.location.origin;
    const curlInsecure = insecure ? ' -k' : '';
    const scriptInsecure = insecure && action !== 'uninstall' ? ' --insecure' : '';
    const enroll = action === 'install' ? ` --token ${token}` : '';
    return `curl -fsSL${curlInsecure} ${origin}/install-agent.sh | sh -s -- ${action}${enroll}${scriptInsecure}`;
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="mcui-page-header">
        <div className="mcui-page-header-meta">
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            节点与内核管理
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            先部署零端口 Agent 建立反向连接，再按需为节点安装并托管代理内核
          </Typography.Text>
        </div>

        <div className="mcui-filter-bar">
          <Input
            allowClear
            autoComplete="off"
            prefix={<SearchOutlined />}
            placeholder="搜索节点名 / IP / 备注"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 210 }}
          />
          <Segmented
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as StatusFilter)}
            options={[
              { label: `全部 (${nodes.length})`, value: 'all' },
              { label: `在线 (${onlineCount})`, value: 'online' },
              { label: `离线 (${nodes.length - onlineCount})`, value: 'offline' },
            ]}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            添加节点
          </Button>
        </div>
      </div>

      {nodes.length === 0 && !isLoading ? (
        <Card className="mcui-card">
          <Empty description="尚未添加任何节点">
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              创建第一台节点
            </Button>
          </Empty>
        </Card>
      ) : filteredNodes.length === 0 ? (
        <Card className="mcui-card">
          <Empty description="没有符合当前筛选条件的节点">
            <Button
              onClick={() => {
                setKeyword('');
                setStatusFilter('all');
              }}
            >
              重置筛选
            </Button>
          </Empty>
        </Card>
      ) : (
        <div className="node-grid">
          {filteredNodes.map((n) => {
            const memPct = n.memTotal > 0 ? Math.min(100, Math.round((n.memUsed / n.memTotal) * 100)) : 0;
            const cpuPct = Math.min(100, Math.round(n.cpuPercent));
            return (
              <Card
                key={n.id}
                className="mcui-node-card"
                size="small"
                hoverable
                onClick={() => navigate(`/nodes/${n.id}`)}
                title={
                  <div className="mcui-node-card-title">
                    <span className={`mcui-dot ${n.online ? 'mcui-dot-online' : 'mcui-dot-offline'}`} />
                    <Tooltip title={n.name}>
                      <span className="mcui-node-card-name">{n.name}</span>
                    </Tooltip>
                    {n.configDirty && (
                      <Tag color="warning" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                        待同步
                      </Tag>
                    )}
                    {n.agentUpdateState === 'updating' ? (
                      <Tag color="processing" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                        更新中
                      </Tag>
                    ) : n.agentUpdateAvailable ? (
                      <Tooltip title={`Agent 可更新: ${n.agentVersion || '-'} → ${n.latestAgentVersion}`}>
                        <Tag color="processing" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                          可更新
                        </Tag>
                      </Tooltip>
                    ) : null}
                  </div>
                }
                extra={
                  <Space size={2} onClick={(e) => e.stopPropagation()}>
                    {n.agentUpdateAvailable && n.online && (
                      n.agentCanSelfUpdate ? (
                        <Popconfirm
                          title={`更新 Agent 至 ${n.latestAgentVersion}？`}
                          description="更新期间 Agent 将短暂重启约 3 秒"
                          onConfirm={() => updateAgentMutation.mutate(n.id)}
                          disabled={n.agentUpdateState === 'updating' || updateAgentMutation.isPending}
                        >
                          <Tooltip title={`一键更新 Agent (${n.latestAgentVersion})`}>
                            <Button
                              size="small"
                              type="text"
                              icon={<CloudUploadOutlined />}
                              loading={n.agentUpdateState === 'updating'}
                              style={{ color: 'var(--ant-color-primary, #2563eb)' }}
                            />
                          </Tooltip>
                        </Popconfirm>
                      ) : (
                        <Tooltip title="当前 Agent 版本不支持远程一键更新，点击查看手动更新命令">
                          <Button
                            size="small"
                            type="text"
                            icon={<CloudUploadOutlined />}
                            onClick={() => rotateToken(n)}
                          />
                        </Tooltip>
                      )
                    )}
                    <Tooltip title="查看该节点入站">
                      <Button
                        size="small"
                        type="text"
                        icon={<ApartmentOutlined />}
                        onClick={() => navigate(`/inbounds?node=${n.id}`)}
                      />
                    </Tooltip>
                    <Tooltip title="操作命令">
                      <Button size="small" type="text" icon={<CopyOutlined />} onClick={() => rotateToken(n)} />
                    </Tooltip>
                    <Tooltip title="编辑节点">
                      <Button
                        size="small"
                        type="text"
                        icon={<EditOutlined />}
                        onClick={() => {
                          setEditingNode(n);
                          editForm.setFieldsValue({
                            name: n.name,
                            publicHost: n.publicHost,
                            remark: n.remark,
                          });
                        }}
                      />
                    </Tooltip>
                  </Space>
                }
              >
                <Space orientation="vertical" size={12} style={{ width: '100%' }}>
                  <div className="mcui-kv-row">
                    <Typography.Text type="secondary" className="mcui-kv-label">
                      出口地址
                    </Typography.Text>
                    <Tooltip title={n.publicHost || n.publicIpv4 || '等待上报'}>
                      <span className="mono mcui-kv-value">{n.publicHost || n.publicIpv4 || '等待上报...'}</span>
                    </Tooltip>
                  </div>

                  <div className="mcui-kv-row">
                    <Typography.Text type="secondary" className="mcui-kv-label">
                      代理内核
                    </Typography.Text>
                    <div style={{ textAlign: 'right', minWidth: 0 }}>
                      <NodeCoreSummary
                        cores={n.cores}
                        emptyText="未安装 · 点击部署"
                        maxInline={2}
                        showStateText={false}
                      />
                    </div>
                  </div>

                  <div className="mcui-form-grid-2">
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <Typography.Text type="secondary">CPU</Typography.Text>
                        <span className="mono">{n.cpuPercent.toFixed(1)}%</span>
                      </div>
                      <Progress percent={cpuPct} size="small" showInfo={false} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                        <Typography.Text type="secondary">内存</Typography.Text>
                        <span className="mono">{memPct}%</span>
                      </div>
                      <Progress percent={memPct} size="small" showInfo={false} strokeColor="#10b981" />
                    </div>
                  </div>

                  <div
                    className="mono"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 12,
                      paddingTop: 6,
                      borderTop: '1px solid var(--mcui-border)',
                      color: 'var(--mcui-text-secondary)',
                    }}
                  >
                    <span className="mcui-nowrap">↑ {formatSpeed(n.netUpRate)}</span>
                    <span className="mcui-nowrap">↓ {formatSpeed(n.netDownRate)}</span>
                    <span className="mcui-nowrap">{n.online ? formatUptime(n.uptime) : '离线'}</span>
                  </div>
                </Space>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Node Modal */}
      <Modal
        title="添加 Agent 节点"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createMutation.isPending}
      >
        <Form form={form} layout="vertical" autoComplete="off" onFinish={(v) => createMutation.mutate(v)}>
          <Form.Item name="name" label="节点名称" rules={[{ required: true, message: '请输入节点名称' }]}>
            <Input placeholder="例如: HK-BGP-01 / Tokyo-CN2" />
          </Form.Item>
          <Form.Item
            name="publicHost"
            label="客户端连接域名或公网 IP (选填)"
            extra="留空时订阅链接自动使用 Agent 探测上报的公网 IP"
          >
            <Input placeholder="例如: hk1.example.com 或 203.0.113.8" />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input placeholder="机房 / 带宽备注" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Edit Node Modal */}
      <Modal
        title="编辑节点"
        open={!!editingNode}
        onCancel={() => setEditingNode(null)}
        onOk={() => editForm.submit()}
        confirmLoading={updateMutation.isPending}
      >
        <Form
          form={editForm}
          layout="vertical"
          autoComplete="off"
          onFinish={(v) => editingNode && updateMutation.mutate({ id: editingNode.id, ...v })}
        >
          <Form.Item name="name" label="节点名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="publicHost" label="连接域名 / 公网 IP">
            <Input />
          </Form.Item>
          <Form.Item name="remark" label="备注">
            <Input />
          </Form.Item>
        </Form>
      </Modal>

      {/* Agent operation commands */}
      <Modal
        title={`Agent 操作命令 — ${enrollModal?.nodeName ?? ''}`}
        open={!!enrollModal}
        onCancel={() => {
          setEnrollModal(null);
          setInsecure(false);
        }}
        footer={null}
        width={720}
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div>
            <Typography.Text strong>配置选项</Typography.Text>
            <div style={{ marginTop: 8 }}>
              <Space>
                <Switch checked={insecure} onChange={setInsecure} aria-label="关闭证书校验" />
                <Typography.Text>关闭证书校验（insecure）</Typography.Text>
              </Space>
            </div>
          </div>
          <Alert
            type="info"
            showIcon
            title="请在节点服务器上以 root 身份执行。Agent 主动连接主控，默认不安装代理内核。"
          />
          {([['install', '安装'], ['update', '更新'], ['uninstall', '卸载']] as const).map(([action, label]) => (
            <div key={action}>
              <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 6 }}>
                <Typography.Text strong>{label} Agent</Typography.Text>
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={async () => {
                    if (!enrollModal) return;
                    try {
                      await copyToClipboard(buildAgentCmd(action, enrollModal.token));
                      message.success(`${label}命令已复制`);
                    } catch (e) {
                      message.error(e instanceof Error ? e.message : '复制失败，请手动复制命令');
                    }
                  }}
                >
                  复制
                </Button>
              </Space>
              <div className="code-box mono">{enrollModal ? buildAgentCmd(action, enrollModal.token) : ''}</div>
            </div>
          ))}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            安装令牌仅可使用一次，有效期 24 小时。更新保留节点配置和凭证；卸载会删除 Agent 程序、服务、配置以及节点上的全部 Agent 数据和内核文件。支持 systemd（Debian / Ubuntu / RHEL 等）与 OpenRC（Alpine Linux）；若无 curl 可先安装 curl 或改用 wget -qO- 拉取脚本。
          </Typography.Text>
        </Space>
      </Modal>

      {/* Node Detail & Multi-Core Slots Drawer (synced with /nodes/:nodeId) */}
      <Drawer
        title={
          activeNode ? (
            <Space>
              <Badge status={activeNode.online ? 'success' : 'default'} />
              <span>{activeNode.name}</span>
              <Tag>{activeNode.online ? '在线' : '离线'}</Tag>
            </Space>
          ) : (
            '节点详情'
          )
        }
        size="large"
        open={drawerOpen}
        onClose={() => navigate('/nodes')}
        extra={
          activeNode && (
            <Space size={6} wrap>
              <Button
                size="small"
                icon={<EditOutlined />}
                onClick={() => {
                  setEditingNode(activeNode);
                  editForm.setFieldsValue({
                    name: activeNode.name,
                    publicHost: activeNode.publicHost,
                    remark: activeNode.remark,
                  });
                }}
              >
                编辑
              </Button>
              <Button
                size="small"
                icon={<ApartmentOutlined />}
                onClick={() => navigate(`/inbounds?node=${activeNode.id}`)}
              >
                入站列表
              </Button>
              <Button
                size="small"
                icon={<SyncOutlined />}
                onClick={() =>
                  apiRequest(`/api/nodes/${activeNode.id}/reconcile`, { method: 'POST' })
                    .then(() => message.success('节点状态已同步'))
                    .catch((e: Error) => message.error(e.message))
                }
              >
                强制同步
              </Button>
              <Popconfirm title="确认删除该节点及其关联入站？" onConfirm={() => deleteMutation.mutate(activeNode.id)}>
                <Button size="small" danger icon={<DeleteOutlined />}>
                  删除
                </Button>
              </Popconfirm>
            </Space>
          )
        }
      >
        {!activeNode ? (
          isLoading ? (
            <div style={{ padding: 48, textAlign: 'center' }}>
              <Spin />
            </div>
          ) : (
            <Empty description="未找到该节点，可能已被删除或路径无效">
              <Button type="primary" onClick={() => navigate('/nodes', { replace: true })}>
                返回节点列表
              </Button>
            </Empty>
          )
        ) : (
          <Space orientation="vertical" size={20} style={{ width: '100%' }}>
            <Descriptions className="mcui-descriptions" size="small" bordered column={{ xs: 1, sm: 2 }}>
              <Descriptions.Item label="主机名">{activeNode.hostname || '-'}</Descriptions.Item>
              <Descriptions.Item label="系统架构">
                {activeNode.os ? `${activeNode.os} / ${activeNode.arch}` : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="公网 IPv4">{activeNode.publicIpv4 || '-'}</Descriptions.Item>
              <Descriptions.Item label="连接地址">{activeNode.publicHost || '自动使用公网 IP'}</Descriptions.Item>
              <Descriptions.Item label="内存占用">
                {activeNode.memTotal > 0
                  ? `${formatBytes(activeNode.memUsed)} / ${formatBytes(activeNode.memTotal)}`
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="Agent 版本">
                <Space size={8} wrap>
                  <span className="mono">{activeNode.agentVersion || '-'}</span>
                  {activeNode.agentUpdateState === 'updating' ? (
                    <Tag color="processing">更新中...</Tag>
                  ) : activeNode.agentUpdateAvailable ? (
                    <>
                      <Tag color="processing">可更新至 {activeNode.latestAgentVersion}</Tag>
                      {activeNode.online && (
                        activeNode.agentCanSelfUpdate ? (
                          <Popconfirm
                            title={`确认将 Agent 更新至 ${activeNode.latestAgentVersion}？`}
                            description="Agent 下载校验完成后将自动重启，期间代理服务可能短暂中断数秒"
                            onConfirm={() => updateAgentMutation.mutate(activeNode.id)}
                          >
                            <Button
                              size="small"
                              type="primary"
                              icon={<CloudUploadOutlined />}
                              loading={updateAgentMutation.isPending}
                            >
                              更新 Agent
                            </Button>
                          </Popconfirm>
                        ) : (
                          <Button size="small" icon={<CloudUploadOutlined />} onClick={() => rotateToken(activeNode)}>
                            手动更新
                          </Button>
                        )
                      )}
                    </>
                  ) : null}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="累计上行">{formatBytes(activeNode.netUpTotal)}</Descriptions.Item>
              <Descriptions.Item label="累计下行">{formatBytes(activeNode.netDownTotal)}</Descriptions.Item>
            </Descriptions>

            {activeNode.agentUpdateState === 'failed' && activeNode.agentUpdateError && (
              <Alert type="error" showIcon title={`Agent 更新失败: ${activeNode.agentUpdateError}`} />
            )}

            <div>
              <div className="mcui-section-header">
                <Space size={8}>
                  <Typography.Text strong style={{ fontSize: 14 }}>
                    内核插槽 (Core Slots)
                  </Typography.Text>
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {installedCount} / {activeCoreSlots.length} 已安装
                  </Tag>
                </Space>
                <Button size="small" icon={<CopyOutlined />} onClick={() => rotateToken(activeNode)}>
                  Agent 命令
                </Button>
              </div>

              {activeCoreSlots.length === 0 ? (
                <Card className="mcui-card" size="small">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="节点尚未上报可用内核插槽，Agent 首次上线后将自动同步"
                  >
                    <Button size="small" icon={<CopyOutlined />} onClick={() => rotateToken(activeNode)}>
                      查看 Agent 安装命令
                    </Button>
                  </Empty>
                </Card>
              ) : (
                <Space orientation="vertical" size={12} style={{ width: '100%' }}>
                  {activeCoreSlots.map((slot) => (
                    <CoreSlotCard
                      key={slot.coreType}
                      nodeId={activeNode.id}
                      nodeOnline={activeNode.online}
                      slot={slot}
                      onOpenLogs={(ct) => openLogs(activeNode.id, ct)}
                      onOpenInbounds={(ct) =>
                        navigate(`/inbounds?node=${activeNode.id}&core=${encodeURIComponent(ct)}`)
                      }
                      onOpenRouting={
                        slot.coreType === 'xray'
                          ? () => navigate(`/routing?node=${activeNode.id}&core=xray`)
                          : undefined
                      }
                      onOpenSingboxRouting={
                        slot.coreType === 'sing-box'
                          ? () => navigate(`/routing?node=${activeNode.id}&core=sing-box`)
                          : undefined
                      }
                    />
                  ))}
                </Space>
              )}
            </div>
          </Space>
        )}
      </Drawer>

      <Modal
        title={
          <Space size={8}>
            <span>{getCoreDescriptor(logsModal.coreType).fullName} 运行日志</span>
            {activeNode && (
              <Button
                size="small"
                type="text"
                icon={<SyncOutlined spin={logsModal.loading} />}
                onClick={() => openLogs(activeNode.id, logsModal.coreType)}
              >
                刷新
              </Button>
            )}
          </Space>
        }
        open={logsModal.open}
        onCancel={() => setLogsModal((prev) => ({ ...prev, open: false }))}
        footer={null}
        width={720}
      >
        {logsModal.loading ? (
          <div style={{ padding: 36, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div className="code-box mono" style={{ maxHeight: 420, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
            {logsModal.lines.length > 0 ? logsModal.lines.join('\n') : '暂无日志输出'}
          </div>
        )}
      </Modal>
    </Space>
  );
}
