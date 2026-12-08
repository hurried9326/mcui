import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Divider,
  Form,
  Input,
  Modal,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SafetyOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { apiRequest, type InboundItem, type RealityProbeResult, type RealityWatchView } from './api';
import { useI18n } from './i18n';

interface RealityWatchModalProps {
  inbound: InboundItem | null;
  onClose: () => void;
}

export default function InboundRealityWatchModal({ inbound, onClose }: RealityWatchModalProps) {
  const { tx } = useI18n();
  const qc = useQueryClient();
  const [form] = Form.useForm<{ enabled: boolean; autoSwitch: boolean; sparesText: string }>();
  const [scanResults, setScanResults] = useState<RealityProbeResult[]>([]);
  const [customCandidates, setCustomCandidates] = useState('');

  const { data: watch, isLoading } = useQuery({
    queryKey: ['reality-watch', inbound?.id],
    queryFn: () => apiRequest<RealityWatchView>(`/api/inbounds/${inbound!.id}/reality-watch`),
    enabled: !!inbound,
  });

  useEffect(() => {
    if (watch) {
      form.setFieldsValue({
        enabled: watch.enabled,
        autoSwitch: watch.autoSwitch,
        sparesText: (watch.spares || []).join('\n'),
      });
    }
  }, [watch, form]);

  useEffect(() => {
    if (!inbound) {
      setScanResults([]);
      setCustomCandidates('');
    }
  }, [inbound]);

  const saveMutation = useMutation({
    mutationFn: (v: { enabled: boolean; autoSwitch: boolean; sparesText: string }) => {
      const spares = (v.sparesText || '')
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return apiRequest<RealityWatchView>(`/api/inbounds/${inbound!.id}/reality-watch`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: v.enabled,
          autoSwitch: v.autoSwitch,
          spares,
        }),
      });
    },
    onSuccess: (data) => {
      qc.setQueryData(['reality-watch', inbound?.id], data);
      qc.invalidateQueries({ queryKey: ['reality-watches'] });
      qc.invalidateQueries({ queryKey: ['inbounds'] });
      message.success(tx('REALITY 自动巡检设置已保存', 'REALITY Watch settings saved'));
    },
    onError: (e: Error) => message.error(e.message),
  });

  const checkMutation = useMutation({
    mutationFn: () =>
      apiRequest<RealityWatchView>(`/api/inbounds/${inbound!.id}/reality-watch/check`, {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: (data) => {
      qc.setQueryData(['reality-watch', inbound?.id], data);
      qc.invalidateQueries({ queryKey: ['reality-watches'] });
      qc.invalidateQueries({ queryKey: ['inbounds'] });
      if (data.lastOk) {
        message.success(
          tx(
            `探测通过：${data.target} (${data.lastLatencyMs} ms)`,
            `Probe OK: ${data.target} (${data.lastLatencyMs} ms)`,
          ),
        );
      } else {
        message.warning(
          tx(`探测失败：${data.lastReason || '未知错误'}`, `Probe failed: ${data.lastReason || 'unknown error'}`),
        );
      }
    },
    onError: (e: Error) => message.error(e.message),
  });

  const scanMutation = useMutation({
    mutationFn: () => {
      const targets = customCandidates
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return apiRequest<RealityProbeResult[]>('/api/xray/reality-scan', {
        method: 'POST',
        body: JSON.stringify({ nodeId: inbound!.nodeId, targets }),
      });
    },
    onSuccess: (list) => {
      setScanResults(list);
    },
    onError: (e: Error) => message.error(e.message),
  });

  const appendSpare = (target: string) => {
    const cur = (form.getFieldValue('sparesText') || '')
      .split(/[\n,;]+/)
      .map((s: string) => s.trim())
      .filter(Boolean);
    if (!cur.includes(target)) {
      cur.push(target);
      form.setFieldValue('sparesText', cur.join('\n'));
      message.success(tx(`已加入备用列表：${target}`, `Added to spares: ${target}`));
    }
  };

  return (
    <Modal
      title={
        <Space size={8}>
          <SafetyOutlined />
          <span>
            {tx('REALITY 目标巡检与扫描', 'REALITY Watch & Scanner')}
            {inbound ? ` — ${inbound.remark}` : ''}
          </span>
        </Space>
      }
      open={!!inbound}
      onCancel={onClose}
      footer={null}
      width={720}
    >
      <Space orientation="vertical" size={14} style={{ width: '100%', marginTop: 8 }}>
        {watch && (
          <Alert
            type={watch.lastCheckedAt === 0 ? 'info' : watch.lastOk ? 'success' : 'error'}
            showIcon
            title={
              <Space size={8} wrap>
                <span>
                  {tx('当前目标', 'Current Target')}: <code className="mono">{watch.target || '-'}</code>
                </span>
                {watch.lastCheckedAt > 0 && (
                  <Tag color={watch.lastOk ? 'success' : 'error'} style={{ marginInlineEnd: 0 }}>
                    {watch.lastOk ? `OK · ${watch.lastLatencyMs} ms` : `${tx('连续失败', 'Fails')}: ${watch.failCount}`}
                  </Tag>
                )}
              </Space>
            }
            description={
              <Space orientation="vertical" size={2}>
                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                  SNI: <span className="mono">{watch.serverName || '-'}</span>
                  {watch.lastCheckedAt > 0
                    ? ` · ${tx('最近检测', 'Last checked')}: ${dayjs(watch.lastCheckedAt).format('YYYY-MM-DD HH:mm:ss')}`
                    : ` · ${tx('尚未检测', 'Never checked')}`}
                </Typography.Text>
                {watch.probe?.tlsVersion && (
                  <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                    {watch.probe.tlsVersion}
                    {watch.probe.alpn ? ` · ALPN: ${watch.probe.alpn}` : ''}
                    {watch.probe.certIssuer ? ` · Issuer: ${watch.probe.certIssuer}` : ''}
                  </Typography.Text>
                )}
                {watch.lastReason && (
                  <Typography.Text type="danger" style={{ fontSize: 12.5 }}>
                    {watch.lastReason}
                  </Typography.Text>
                )}
              </Space>
            }
            action={
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={checkMutation.isPending}
                onClick={() => checkMutation.mutate()}
              >
                {tx('立即检测', 'Check Now')}
              </Button>
            }
          />
        )}

        <Form form={form} layout="vertical" onFinish={(v) => saveMutation.mutate(v)} disabled={isLoading}>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 12 }}>
            <Form.Item name="enabled" label={tx('启用后台自动巡检 (每 10 分钟)', 'Enable Auto Watch (every 10m)')} valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
            <Form.Item name="autoSwitch" label={tx('连续 3 次失败自动切换备用目标', 'Auto-switch after 3 failures')} valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
          </div>
          <Form.Item
            name="sparesText"
            label={tx('备用伪装目标 (每行一个 host:port，最多 10 个，按顺序优先切换)', 'Spare Targets (one host:port per line, max 10)')}
          >
            <Input.TextArea rows={3} className="mono" placeholder={'www.apple.com:443\ngateway.icloud.com:443'} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={saveMutation.isPending}>
            {tx('保存巡检配置', 'Save Watch Config')}
          </Button>
        </Form>

        <Divider style={{ margin: '6px 0' }} />

        <div>
          <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
            {tx('从节点扫描 REALITY 候选目标 (TLS 1.3)', 'Scan REALITY Candidates from Node (TLS 1.3)')}
          </Typography.Text>
          <Space.Compact style={{ width: '100%', marginBottom: 10 }}>
            <Input
              value={customCandidates}
              onChange={(e) => setCustomCandidates(e.target.value)}
              placeholder={tx('留空扫描内置推荐目标，或输入逗号分隔域名如 www.microsoft.com:443,www.apple.com:443', 'Leave empty for built-in candidates, or comma-separated host:port')}
            />
            <Button
              icon={<RadarChartOutlined />}
              loading={scanMutation.isPending}
              onClick={() => scanMutation.mutate()}
            >
              {tx('开始扫描', 'Scan')}
            </Button>
          </Space.Compact>

          {scanResults.length > 0 && (
            <Table
              rowKey="target"
              size="small"
              pagination={false}
              dataSource={scanResults}
              columns={[
                { title: tx('目标', 'Target'), dataIndex: 'target', render: (v: string) => <span className="mono">{v}</span> },
                {
                  title: tx('结果', 'Status'),
                  width: 110,
                  render: (_, r) =>
                    r.ok ? (
                      <Tag icon={<CheckCircleOutlined />} color="success">
                        {r.latencyMs} ms
                      </Tag>
                    ) : (
                      <Tag icon={<CloseCircleOutlined />} color="error">
                        {tx('不可用', 'Failed')}
                      </Tag>
                    ),
                },
                {
                  title: 'TLS / ALPN',
                  width: 130,
                  render: (_, r) => (r.ok ? `${r.tlsVersion || 'TLS 1.3'} ${r.alpn || ''}` : <Typography.Text type="danger" style={{ fontSize: 12 }}>{r.error}</Typography.Text>),
                },
                {
                  title: tx('操作', 'Action'),
                  width: 96,
                  align: 'right',
                  render: (_, r) => (
                    <Button size="small" type="link" disabled={!r.ok} onClick={() => appendSpare(r.target)}>
                      {tx('加入备用', 'Add Spare')}
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </div>

        {watch && watch.events && watch.events.length > 0 && (
          <>
            <Divider style={{ margin: '6px 0' }} />
            <div>
              <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                {tx('最近切换事件', 'Recent Switch Events')}
              </Typography.Text>
              <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                {watch.events.slice(0, 6).map((ev, idx) => (
                  <div key={`${ev.at}-${idx}`} className="code-box" style={{ padding: '6px 10px', fontSize: 12 }}>
                    <span className="mono">{dayjs(ev.at).format('MM-DD HH:mm:ss')}</span>{' '}
                    <span>{ev.from}</span>
                    {ev.to ? <strong> → {ev.to}</strong> : null}
                    <Typography.Text type="secondary"> · {ev.reason}</Typography.Text>
                  </div>
                ))}
              </Space>
            </div>
          </>
        )}
      </Space>
    </Modal>
  );
}
