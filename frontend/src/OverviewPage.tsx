import { useMemo, useState } from 'react';
import { Button, Card, Empty, Progress, Segmented, Space, Table, Tag, Tooltip, Typography } from 'antd';
import {
  ApartmentOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  BarChartOutlined,
  ClusterOutlined,
  DeploymentUnitOutlined,
  RightOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import {
  apiRequest,
  formatBytes,
  formatSpeed,
  formatUptime,
  type AnalyticsOverview,
  type NodeItem,
  type OverviewStats,
} from './api';
import { NodeCoreSummary } from './CoreWidgets';
import { compareCoreType, getCoreDescriptor, isCoreAwaitingConfig } from './cores';

function resourceStrokeColor(percent: number, baseColor: string): string {
  if (percent >= 85) return '#ef4444';
  if (percent >= 70) return '#f59e0b';
  return baseColor;
}

export default function OverviewPage() {
  const navigate = useNavigate();
  const [analyticsRange, setAnalyticsRange] = useState<'24h' | '7d' | '30d'>('24h');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const { data: stats } = useQuery({
    queryKey: ['overview'],
    queryFn: () => apiRequest<OverviewStats>('/api/overview'),
    refetchInterval: 4000,
  });

  const { data: analytics } = useQuery({
    queryKey: ['overview-analytics', analyticsRange],
    queryFn: () => apiRequest<AnalyticsOverview>(`/api/overview/analytics?range=${analyticsRange}`),
    refetchInterval: 30000,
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
          <Space size={8} wrap>
            <BarChartOutlined />
            <span>流量历史趋势与排行</span>
            {analytics && (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                周期总计 {formatBytes(analytics.totalUp + analytics.totalDown)}
              </Tag>
            )}
            {analytics && (
              <Tag color={analytics.averageUptimePct >= 99 ? 'success' : analytics.averageUptimePct >= 95 ? 'warning' : 'error'} style={{ marginInlineEnd: 0 }}>
                平均在线率 {analytics.averageUptimePct.toFixed(1)}%
              </Tag>
            )}
          </Space>
        }
        extra={
          <Segmented<'24h' | '7d' | '30d'>
            size="small"
            value={analyticsRange}
            onChange={(v) => {
              setHoveredIdx(null);
              setAnalyticsRange(v);
            }}
            options={[
              { label: '24 小时', value: '24h' },
              { label: '7 天', value: '7d' },
              { label: '30 天', value: '30d' },
            ]}
          />
        }
      >
        {(() => {
          const series = analytics?.series ?? [];
          const maxTotal = Math.max(1, ...series.map((p) => p.up + p.down));
          const activePoint = hoveredIdx !== null ? series[hoveredIdx] : null;
          return (
            <Space orientation="vertical" size={16} style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Space size={16}>
                  <span style={{ fontSize: 12.5 }}>
                    <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: '#10b981', marginRight: 6 }} />
                    上行 {formatBytes(analytics?.totalUp ?? 0)}
                  </span>
                  <span style={{ fontSize: 12.5 }}>
                    <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: '#3b82f6', marginRight: 6 }} />
                    下行 {formatBytes(analytics?.totalDown ?? 0)}
                  </span>
                </Space>
                <Typography.Text type="secondary" className="mono" style={{ fontSize: 12 }}>
                  {activePoint
                    ? `${dayjs(activePoint.timestamp).format(analyticsRange === '30d' ? 'MM-DD' : 'MM-DD HH:mm')} · ↑${formatBytes(activePoint.up)} / ↓${formatBytes(activePoint.down)}`
                    : '悬停柱状条查看各时段明细'}
                </Typography.Text>
              </div>

              <div style={{ width: '100%', overflowX: 'auto' }}>
                <svg viewBox="0 0 720 170" style={{ width: '100%', height: 170, display: 'block' }}>
                  {[0, 0.5, 1].map((ratio) => {
                    const y = 140 - ratio * 120;
                    return (
                      <line
                        key={ratio}
                        x1={0}
                        y1={y}
                        x2={720}
                        y2={y}
                        stroke="var(--mcui-border)"
                        strokeDasharray={ratio === 0 ? undefined : '3 3'}
                      />
                    );
                  })}
                  {series.map((pt, idx) => {
                    const slotW = 720 / Math.max(1, series.length);
                    const barW = Math.max(4, Math.min(18, slotW * 0.62));
                    const x = idx * slotW + (slotW - barW) / 2;
                    const downH = (pt.down / maxTotal) * 120;
                    const upH = (pt.up / maxTotal) * 120;
                    const isHover = hoveredIdx === idx;
                    const showLabel =
                      series.length <= 12 || idx === 0 || idx === series.length - 1 || idx % Math.ceil(series.length / 6) === 0;
                    return (
                      <g
                        key={pt.timestamp}
                        onMouseEnter={() => setHoveredIdx(idx)}
                        onMouseLeave={() => setHoveredIdx(null)}
                        style={{ cursor: 'pointer' }}
                      >
                        <rect x={idx * slotW} y={10} width={slotW} height={140} fill="transparent" />
                        <rect
                          x={x}
                          y={140 - downH}
                          width={barW}
                          height={Math.max(pt.down > 0 ? 2 : 0, downH)}
                          rx={2}
                          fill="#3b82f6"
                          opacity={isHover ? 1 : 0.82}
                        />
                        <rect
                          x={x}
                          y={140 - downH - upH}
                          width={barW}
                          height={Math.max(pt.up > 0 ? 2 : 0, upH)}
                          rx={2}
                          fill="#10b981"
                          opacity={isHover ? 1 : 0.85}
                        />
                        {showLabel && (
                          <text
                            x={x + barW / 2}
                            y={158}
                            textAnchor="middle"
                            fontSize="10"
                            fill="currentColor"
                            opacity={0.55}
                          >
                            {dayjs(pt.timestamp).format(analyticsRange === '24h' ? 'HH:mm' : 'MM/DD')}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
                <div style={{ border: '1px solid var(--mcui-border)', borderRadius: 10, padding: '12px 14px' }}>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 10 }}>
                    Top 节点排行 ({analyticsRange})
                  </Typography.Text>
                  {analytics && analytics.topNodes.length > 0 ? (
                    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                      {analytics.topNodes.slice(0, 5).map((item, idx) => (
                        <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <Space size={6} style={{ minWidth: 0 }}>
                            <Tag style={{ marginInlineEnd: 0 }}>#{idx + 1}</Tag>
                            <Typography.Text ellipsis style={{ maxWidth: 140 }}>
                              {item.name}
                            </Typography.Text>
                            {item.uptimePct !== undefined && (
                              <Tag color={item.uptimePct >= 99 ? 'success' : 'warning'} style={{ marginInlineEnd: 0 }}>
                                {item.uptimePct.toFixed(1)}%
                              </Tag>
                            )}
                          </Space>
                          <Typography.Text className="mono" style={{ fontSize: 12.5 }}>
                            {formatBytes(item.total)}
                          </Typography.Text>
                        </div>
                      ))}
                    </Space>
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无周期节点流量记录" />
                  )}
                </div>

                <div style={{ border: '1px solid var(--mcui-border)', borderRadius: 10, padding: '12px 14px' }}>
                  <Typography.Text strong style={{ display: 'block', marginBottom: 10 }}>
                    Top 客户端排行 ({analyticsRange})
                  </Typography.Text>
                  {analytics && analytics.topClients.length > 0 ? (
                    <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                      {analytics.topClients.slice(0, 5).map((item, idx) => (
                        <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <Space size={6} style={{ minWidth: 0 }}>
                            <Tag style={{ marginInlineEnd: 0 }}>#{idx + 1}</Tag>
                            <Typography.Text ellipsis style={{ maxWidth: 180 }}>
                              {item.name}
                            </Typography.Text>
                          </Space>
                          <Typography.Text className="mono" style={{ fontSize: 12.5 }}>
                            {formatBytes(item.total)}
                          </Typography.Text>
                        </div>
                      ))}
                    </Space>
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无周期客户端流量记录" />
                  )}
                </div>
              </div>
            </Space>
          );
        })()}
      </Card>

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
