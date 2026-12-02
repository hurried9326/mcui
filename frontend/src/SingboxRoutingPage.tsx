import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Input, Segmented, Select, Space, Spin, Typography, message } from 'antd';
import SingboxVisual from './SingboxVisual';
import { useSearchParams } from 'react-router-dom';
import { SaveOutlined, SyncOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, type NodeItem, type NodeSingboxConfigView } from './api';

const { TextArea } = Input;

function formatJSON(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2);
}

export default function SingboxRoutingPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialNodeId = Number(new URLSearchParams(window.location.search).get('node'));
  const [selectedNodeId, setSelectedNodeId] = useState<number | undefined>(
    Number.isInteger(initialNodeId) && initialNodeId > 0 ? initialNodeId : undefined,
  );
  const [view, setView] = useState<'visual' | 'json'>('visual');
  const [endpoints, setEndpoints] = useState('[]');
  const [outbounds, setOutbounds] = useState('[]');
  const [route, setRoute] = useState('{}');
  const [dns, setDNS] = useState('{}');
  const [ruleSet, setRuleSet] = useState('[]');
  const nodesQuery = useQuery({ queryKey: ['nodes'], queryFn: () => apiRequest<NodeItem[]>('/api/nodes') });
  const nodes = nodesQuery.data ?? [];
  const eligibleNodes = useMemo(
    () => nodes.filter((node) => node.cores?.some((core) => core.coreType === 'sing-box' && core.installed)),
    [nodes],
  );

  useEffect(() => {
    if (nodesQuery.isLoading) return;
    if (!selectedNodeId && eligibleNodes.length > 0) setSelectedNodeId(eligibleNodes[0].id);
    if (selectedNodeId && !eligibleNodes.some((node) => node.id === selectedNodeId)) setSelectedNodeId(undefined);
  }, [eligibleNodes, nodesQuery.isLoading, selectedNodeId]);

  const configQuery = useQuery({
    queryKey: ['singbox-config', selectedNodeId],
    queryFn: () => apiRequest<NodeSingboxConfigView>(`/api/nodes/${selectedNodeId}/singbox-config`),
    enabled: selectedNodeId !== undefined,
  });

  useEffect(() => {
    if (!configQuery.data) return;
    setEndpoints(formatJSON(configQuery.data.endpoints));
    setOutbounds(formatJSON(configQuery.data.outbounds));
    setRoute(formatJSON(configQuery.data.route));
    setDNS(formatJSON(configQuery.data.dns));
    setRuleSet(formatJSON(configQuery.data.ruleSet));
  }, [configQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!selectedNodeId) throw new Error('请选择已安装 sing-box 的节点');
      const payload = {
        endpoints: JSON.parse(endpoints),
        outbounds: JSON.parse(outbounds),
        route: JSON.parse(route),
        dns: JSON.parse(dns),
        ruleSet: JSON.parse(ruleSet),
      };
      return apiRequest<NodeSingboxConfigView>(`/api/nodes/${selectedNodeId}/singbox-config`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (saved) => {
      qc.setQueryData(['singbox-config', selectedNodeId], saved);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      if (saved.syncStatus === 'pending') message.warning(`配置已保存，暂未生效${saved.syncErrors?.length ? `：${saved.syncErrors.join('；')}` : '，等待节点下发'}`);
      else message.success('配置已下发');
    },
    onError: (error: Error) => message.error(error.message),
  });

  const dirty = !!configQuery.data && (endpoints !== formatJSON(configQuery.data.endpoints) || outbounds !== formatJSON(configQuery.data.outbounds) || route !== formatJSON(configQuery.data.route) || dns !== formatJSON(configQuery.data.dns) || ruleSet !== formatJSON(configQuery.data.ruleSet));

  const sections = [
    { key: 'endpoints', title: '端点', hint: 'WireGuard endpoint 可承载 WARP 等隧道。将端点 tag 用作路由目标。', value: endpoints, set: setEndpoints, rows: 10 },
    { key: 'outbounds', title: '出站', hint: '可配置 direct、block、socks、shadowsocks、wireguard 等。链式出站通过 dial.detour 引用上游 tag。', value: outbounds, set: setOutbounds, rows: 11 },
    { key: 'route', title: '路由', hint: '填写 sing-box route 对象。规则使用 action 与 outbound，可引用下面的规则集。', value: route, set: setRoute, rows: 10 },
    { key: 'dns', title: 'DNS', hint: '填写 sing-box 顶层 dns 对象。', value: dns, set: setDNS, rows: 8 },
    { key: 'rule-set', title: '规则集 SRS', hint: '填写 rule_set 数组。远程 SRS 示例为 {"type":"remote","tag":"blocklist","format":"binary","url":"https://example.org/rules.srs"}。', value: ruleSet, set: setRuleSet, rows: 8 },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
          <div>
            <Typography.Title level={4} style={{ margin: 0 }}>sing-box 路由与出站</Typography.Title>
            <Typography.Text type="secondary">独立管理节点出站、分流、DNS 和 SRS 规则集，保存时由节点内核预检。</Typography.Text>
          </div>
          <Space>
            <Select
              style={{ minWidth: 230 }}
              placeholder="选择 sing-box 节点"
              value={selectedNodeId}
              onChange={(nodeId) => {
                if (dirty && !window.confirm('当前配置有未保存的修改，确认切换节点？')) return;
                setSelectedNodeId(nodeId);
                const next = new URLSearchParams(searchParams);
                next.set('node', String(nodeId));
                setSearchParams(next);
              }}
              options={eligibleNodes.map((node) => ({ label: node.name, value: node.id }))}
            />
            <Segmented value={view} onChange={(value) => setView(value as 'visual' | 'json')} options={[{ label: '可视化', value: 'visual' }, { label: '高级 JSON', value: 'json' }]} />
            <Button icon={<SyncOutlined spin={configQuery.isFetching} />} disabled={!selectedNodeId} onClick={() => { if (!dirty || window.confirm('当前配置有未保存的修改，确认重载？')) void configQuery.refetch(); }}>
              重载
            </Button>
            <Button type="primary" icon={<SaveOutlined />} disabled={!selectedNodeId} loading={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              保存并下发
            </Button>
          </Space>
        </Space>
      </Card>

      {eligibleNodes.length === 0 ? (
        <Alert type="info" showIcon title="暂无已安装 sing-box 的在线节点" description="先在节点与内核页面安装 sing-box，再配置节点路由。" />
      ) : configQuery.isLoading ? (
        <Card><div style={{ textAlign: 'center', padding: 36 }}><Spin /></div></Card>
      ) : configQuery.isError ? (
        <Alert type="error" showIcon title="读取 sing-box 配置失败" description={(configQuery.error as Error).message} />
      ) : view === 'visual' ? (
        <SingboxVisual outbounds={outbounds} setOutbounds={setOutbounds} route={route} setRoute={setRoute} endpoints={endpoints} ruleSet={ruleSet} />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 480px), 1fr))', gap: 16 }}>
          {sections.map((section) => (
            <Card key={section.key} size="small" title={section.title}>
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>{section.hint}</Typography.Paragraph>
              <TextArea
                value={section.value}
                onChange={(event) => section.set(event.target.value)}
                autoSize={{ minRows: section.rows, maxRows: 26 }}
                spellCheck={false}
                className="mono"
              />
            </Card>
          ))}
        </div>
      )}
      {configQuery.data?.isDefault && <Alert type="info" showIcon title="正在使用安全默认配置" description="默认拒绝私有目标 IP，并直接连接未匹配的流量。" />}
      {configQuery.data?.syncErrors && configQuery.data.syncErrors.length > 0 && (
        <Alert type="error" showIcon title="最近一次下发未完成" description={configQuery.data.syncErrors.join('；')} />
      )}
    </Space>
  );
}
