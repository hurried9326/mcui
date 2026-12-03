import { useMemo } from 'react';
import { Button, Card, Progress, Space, Table, Tag, Tooltip, Typography } from 'antd';
import {
  ApartmentOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  ClusterOutlined,
  DeploymentUnitOutlined,
  RightOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { apiRequest, formatBytes, formatSpeed, formatUptime, type NodeItem, type OverviewStats } from './api';
import { NodeCoreSummary } from './CoreWidgets';
import { compareCoreType, getCoreDescriptor, isCoreAwaitingConfig } from './cores';

function resourceStrokeColor(percent: number, baseColor: string): string {
  if (percent >= 85) return '#ef4444';
  if (percent >= 70) return '#f59e0b';
  return baseColor;
}

export default function OverviewPage() {
  const navigate = useNavigate();

  const { data: stats } = useQuery({
    queryKey: ['overview'],
    queryFn: () => apiRequest<OverviewStats>('/api/overview'),
    refetchInterval: 4000,
  });

  const { data: nodes = [], isLoading } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => apiRequest<NodeItem[]>('/api/nodes'),
    refetchInterval: 5000,
  });

  const installedCoreSummary = useMemo(() => {
    const types = new Set<string>();
    let awaitingCount = 0;
    for (const n of nodes) {
      for (const c of n.cores ?? []) {
        if (c.installed) {
          types.add(c.coreType);
          if (isCoreAwaitingConfig(c)) awaitingCount++;
        }
      }
    }
    if (types.size === 0) return '多代理内核按需部署托管';
    const names = Array.from(types)
      .sort(compareCoreType)
      .map((ct) => getCoreDescriptor(ct).name);
    const base = `已部署 ${names.join(' · ')}`;
    return awaitingCount > 0 ? `${base}（${awaitingCount} 个待配置）` : base;
  }, [nodes]);

  return (
    <Space orientation="vertical" size={20} style={{ width: '100%' }}>
      <div className="mcui-page-header">
        <div className="mcui-page-header-meta">
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            集群运行总览
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            汇总全部受控 Agent、代理内核实例与跨节点流量吞吐
          </Typography.Text>
        </div>
        <Space size={8} wrap>
          <Button icon={<ClusterOutlined />} onClick={() => navigate('/nodes')}>
            节点管理
          </Button>
          <Button type="primary" icon={<ApartmentOutlined />} onClick={() => navigate('/inbounds')}>
            入站管理
          </Button>
        </Space>
      </div>

      <div className="stat-grid">
        <Card className="mcui-kpi-card" size="small">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                在线节点 / 总节点
              </Typography.Text>
              <div className="mono mcui-nowrap" style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, marginTop: 6 }}>
                {stats?.onlineNodes ?? 0}
                <Typography.Text type="secondary" style={{ fontSize: 14, fontWeight: 500, marginLeft: 4 }}>
                  / {stats?.totalNodes ?? 0}
                </Typography.Text>
              </div>
              <Typography.Text type="secondary" className="mcui-ellipsis" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
                零端口出站 WebSocket 隧道
              </Typography.Text>
            </div>
            <div className="mcui-kpi-icon" style={{ background: 'rgba(37, 99, 235, 0.12)', color: '#2563eb' }}>
              <ClusterOutlined />
            </div>
          </div>
        </Card>

        <Card className="mcui-kpi-card" size="small">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                运行中内核 / 已安装
              </Typography.Text>
              <div className="mono mcui-nowrap" style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, marginTop: 6 }}>
                {stats?.runningCores ?? 0}
                <Typography.Text type="secondary" style={{ fontSize: 14, fontWeight: 500, marginLeft: 4 }}>
                  / {stats?.installedCores ?? 0}
                </Typography.Text>
              </div>
              <Tooltip title={installedCoreSummary}>
                <Typography.Text type="secondary" className="mcui-ellipsis" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
                  {installedCoreSummary}
                </Typography.Text>
              </Tooltip>
            </div>
            <div className="mcui-kpi-icon" style={{ background: 'rgba(16, 185, 129, 0.12)', color: '#10b981' }}>
              <ThunderboltOutlined />
            </div>
          </div>
        </Card>

        <Card className="mcui-kpi-card" size="small">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                入站配置 / 活跃客户
              </Typography.Text>
              <div className="mono mcui-nowrap" style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, marginTop: 6 }}>
                {stats?.totalInbounds ?? 0}
                <Typography.Text type="secondary" style={{ fontSize: 14, fontWeight: 500, marginLeft: 6 }}>
                  入站
                </Typography.Text>
              </div>
              <Typography.Text type="secondary" className="mcui-ellipsis" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
                活跃客户 {stats?.activeClients ?? 0} / {stats?.totalClients ?? 0}
              </Typography.Text>
            </div>
            <div className="mcui-kpi-icon" style={{ background: 'rgba(139, 92, 246, 0.12)', color: '#8b5cf6' }}>
              <DeploymentUnitOutlined />
            </div>
          </div>
        </Card>

        <Card className="mcui-kpi-card" size="small">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                全网实时吞吐
              </Typography.Text>
              <div className="mono mcui-nowrap" style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.45, marginTop: 6 }}>
                <div style={{ color: '#10b981' }}>
                  <ArrowUpOutlined /> {formatSpeed(stats?.netUpRate ?? 0)}
                </div>
                <div style={{ color: '#3b82f6' }}>
                  <ArrowDownOutlined /> {formatSpeed(stats?.netDownRate ?? 0)}
                </div>
              </div>
              <Tooltip title={`累计上行 ${formatBytes(stats?.totalTrafficUp ?? 0)} / 累计下行 ${formatBytes(stats?.totalTrafficDn ?? 0)}`}>
                <Typography.Text type="secondary" className="mono mcui-ellipsis" style={{ fontSize: 11.5, marginTop: 2, display: 'block' }}>
                  累计 ↑{formatBytes(stats?.totalTrafficUp ?? 0)} / ↓{formatBytes(stats?.totalTrafficDn ?? 0)}
                </Typography.Text>
              </Tooltip>
            </div>
            <div className="mcui-kpi-icon" style={{ background: 'rgba(14, 165, 233, 0.12)', color: '#0ea5e9' }}>
              <ArrowUpOutlined />
            </div>
          </div>
        </Card>
      </div>

      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <TeamOutlined />
            <span>节点实时矩阵</span>
            <Tag>{nodes.length} 台</Tag>
          </Space>
        }
        extra={
          <Button type="link" size="small" onClick={() => navigate('/nodes')}>
            全部节点 <RightOutlined />
          </Button>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={isLoading}
          pagination={{ pageSize: 12, hideOnSinglePage: true }}
          dataSource={nodes}
          scroll={{ x: 960 }}
          onRow={(record) => ({
            onClick: () => navigate(`/nodes/${record.id}`),
            className: 'mcui-clickable-row',
          })}
          locale={{ emptyText: '暂无节点，请前往「节点与内核」添加首台 Agent' }}
          columns={[
            {
              title: '节点',
              key: 'name',
              width: 240,
              render: (_, r) => (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span className={`mcui-dot ${r.online ? 'mcui-dot-online' : 'mcui-dot-offline'}`} />
                    <Tooltip title={r.name}>
                      <span className="mcui-ellipsis" style={{ fontWeight: 600 }}>
                        {r.name}
                      </span>
                    </Tooltip>
                    {r.configDirty && <Tag color="warning" style={{ marginInlineEnd: 0 }}>待同步</Tag>}
                    {r.agentUpdateState === 'updating' ? (
                      <Tag color="processing" style={{ marginInlineEnd: 0 }}>更新中</Tag>
                    ) : r.agentUpdateAvailable ? (
                      <Tooltip title={`Agent 可更新: ${r.agentVersion || '-'} → ${r.latestAgentVersion}`}>
                        <Tag color="processing" style={{ marginInlineEnd: 0 }}>可更新</Tag>
                      </Tooltip>
                    ) : null}
                  </div>
                  {(r.publicHost || r.publicIpv4) && (
                    <Typography.Text type="secondary" className="mono mcui-ellipsis" style={{ fontSize: 12, paddingLeft: 19 }}>
                      {r.publicHost || r.publicIpv4}
                    </Typography.Text>
                  )}
                </div>
              ),
            },
            {
              title: '内核状态',
              key: 'cores',
              width: 220,
              render: (_, r) => <NodeCoreSummary cores={r.cores} emptyText="未安装内核" maxInline={2} />,
            },
            {
              title: 'CPU / 内存',
              key: 'res',
              width: 210,
              render: (_, r) => {
                const cpuPct = Math.min(100, Math.round(r.cpuPercent));
                const memPct = r.memTotal > 0 ? Math.min(100, Math.round((r.memUsed / r.memTotal) * 100)) : 0;
                return (
                  <Space size={12} style={{ width: '100%' }}>
                    <div style={{ width: 88 }}>
                      <Typography.Text style={{ fontSize: 11 }} className="mcui-nowrap" type="secondary">
                        CPU {r.cpuPercent.toFixed(0)}%
                      </Typography.Text>
                      <Progress
                        percent={cpuPct}
                        size="small"
                        showInfo={false}
                        strokeColor={resourceStrokeColor(cpuPct, '#2563eb')}
                      />
                    </div>
                    <div style={{ width: 88 }}>
                      <Typography.Text style={{ fontSize: 11 }} className="mcui-nowrap" type="secondary">
                        MEM {memPct}%
                      </Typography.Text>
                      <Progress
                        percent={memPct}
                        size="small"
                        showInfo={false}
                        strokeColor={resourceStrokeColor(memPct, '#10b981')}
                      />
                    </div>
                  </Space>
                );
              },
            },
            {
              title: '实时速率',
              key: 'rate',
              width: 190,
              render: (_, r) => (
                <span className="mono mcui-nowrap" style={{ fontSize: 12.5 }}>
                  ↑ {formatSpeed(r.netUpRate)} / ↓ {formatSpeed(r.netDownRate)}
                </span>
              ),
            },
            {
              title: '在线时长',
              key: 'uptime',
              width: 100,
              render: (_, r) => (
                <span className="mono mcui-nowrap" style={{ fontSize: 12.5 }}>
                  {r.online ? formatUptime(r.uptime) : '离线'}
                </span>
              ),
            },
            {
              title: '快捷操作',
              key: 'actions',
              width: 112,
              align: 'right',
              render: (_, r) => (
                <div className="mcui-table-actions" onClick={(e) => e.stopPropagation()}>
                  <Button type="link" size="small" style={{ paddingInline: 4 }} onClick={() => navigate(`/nodes/${r.id}`)}>
                    详情
                  </Button>
                  <Button type="link" size="small" style={{ paddingInline: 4 }} onClick={() => navigate(`/inbounds?node=${r.id}`)}>
                    入站
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
