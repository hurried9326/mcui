import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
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
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useMemo, useState } from 'react';
import type { XrayDnsConfig, XrayDnsServerEntry, XrayDnsServerObject, XrayFakeDnsEntry } from '../api';
import { useI18n } from '../i18n';
import {
  DNS_PRESETS,
  DNS_QUERY_STRATEGIES,
  getBlockDomainsOptions,
  getDomainsOptions,
  getIpsOptions,
} from './constants';
import { parseCommaList } from './outboundAdapter';
import type { XrayTemplateState } from './types';

const { Text } = Typography;

export interface DnsSectionProps {
  template: XrayTemplateState;
  mutateTemplate: (mutator: (draft: XrayTemplateState) => void) => void;
}

interface DnsServerFormState {
  address: string;
  port?: number;
  domains?: string[];
  expectedIPs?: string[];
  unexpectedIPs?: string[];
  queryStrategy?: string;
  tag?: string;
  clientIP?: string;
  timeoutMs?: number;
  skipFallback?: boolean;
  disableCache?: boolean;
  finalQuery?: boolean;
  serveStale?: boolean;
  serveExpiredTTL?: number;
}

function serverAddr(entry: XrayDnsServerEntry): string {
  return typeof entry === 'string' ? entry : entry.address || '';
}

function extractServerForm(entry?: XrayDnsServerEntry | null): DnsServerFormState {
  if (!entry) {
    return {
      address: '1.1.1.1',
      queryStrategy: 'UseIP',
      domains: [],
      expectedIPs: [],
      unexpectedIPs: [],
    };
  }
  if (typeof entry === 'string') {
    return {
      address: entry,
      queryStrategy: 'UseIP',
      domains: [],
      expectedIPs: [],
      unexpectedIPs: [],
    };
  }
  return {
    address: entry.address || '',
    port: entry.port,
    domains: entry.domains ? [...entry.domains] : [],
    expectedIPs: entry.expectedIPs || entry.expectIPs ? [...(entry.expectedIPs || entry.expectIPs || [])] : [],
    unexpectedIPs: entry.unexpectedIPs ? [...entry.unexpectedIPs] : [],
    queryStrategy: entry.queryStrategy || 'UseIP',
    tag: entry.tag,
    clientIP: entry.clientIP,
    timeoutMs: entry.timeoutMs,
    skipFallback: Boolean(entry.skipFallback),
    disableCache: Boolean(entry.disableCache),
    finalQuery: Boolean(entry.finalQuery),
    serveStale: Boolean(entry.serveStale),
    serveExpiredTTL: entry.serveExpiredTTL,
  };
}

function buildServerWire(vals: DnsServerFormState): XrayDnsServerEntry {
  const addr = vals.address.trim();
  const isPlain =
    (!vals.port || vals.port === 53) &&
    (!vals.domains || vals.domains.length === 0) &&
    (!vals.expectedIPs || vals.expectedIPs.length === 0) &&
    (!vals.unexpectedIPs || vals.unexpectedIPs.length === 0) &&
    (!vals.queryStrategy || vals.queryStrategy === 'UseIP') &&
    !vals.tag?.trim() &&
    !vals.clientIP?.trim() &&
    (!vals.timeoutMs || vals.timeoutMs === 4000) &&
    !vals.skipFallback &&
    !vals.disableCache &&
    !vals.finalQuery &&
    !vals.serveStale;

  if (isPlain) return addr;

  const obj: XrayDnsServerObject = { address: addr };
  if (vals.port && vals.port > 0 && vals.port !== 53) obj.port = vals.port;
  if (vals.domains && vals.domains.length > 0) obj.domains = vals.domains;
  if (vals.expectedIPs && vals.expectedIPs.length > 0) obj.expectedIPs = vals.expectedIPs;
  if (vals.unexpectedIPs && vals.unexpectedIPs.length > 0) obj.unexpectedIPs = vals.unexpectedIPs;
  if (vals.queryStrategy && vals.queryStrategy !== 'UseIP') obj.queryStrategy = vals.queryStrategy;
  if (vals.tag?.trim()) obj.tag = vals.tag.trim();
  if (vals.clientIP?.trim()) obj.clientIP = vals.clientIP.trim();
  if (vals.timeoutMs && vals.timeoutMs !== 4000) obj.timeoutMs = vals.timeoutMs;
  if (vals.skipFallback) obj.skipFallback = true;
  if (vals.disableCache) obj.disableCache = true;
  if (vals.finalQuery) obj.finalQuery = true;
  if (vals.serveStale) {
    obj.serveStale = true;
    if (vals.serveExpiredTTL) obj.serveExpiredTTL = vals.serveExpiredTTL;
  }
  return obj;
}

function isPrivateDnsAddress(addr: string): boolean {
  const lower = addr.toLowerCase().trim();
  return (
    lower === 'localhost' ||
    lower.startsWith('127.') ||
    lower.startsWith('10.') ||
    lower.startsWith('192.168.') ||
    /^172\.(1[6-9]|2[0-9]|3[01])\./.test(lower)
  );
}

export default function DnsSection({ template, mutateTemplate }: DnsSectionProps) {
  const { tx } = useI18n();
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [editingServerIdx, setEditingServerIdx] = useState<number | null>(null);
  const [presetsModalOpen, setPresetsModalOpen] = useState(false);
  const [serverForm] = Form.useForm<DnsServerFormState>();

  const domainsOptions = useMemo(() => getDomainsOptions(tx), [tx]);
  const blockDomainsOptions = useMemo(() => getBlockDomainsOptions(tx), [tx]);
  const ipsOptions = useMemo(() => getIpsOptions(tx), [tx]);

  const [newHostKey, setNewHostKey] = useState('');
  const [newHostVals, setNewHostVals] = useState('');

  const dns = template.dns;
  const fakedns = template.fakedns || [];
  const servers = dns?.servers || [];

  const hasPrivateDnsBlockedConflict = useMemo(() => {
    if (!dns) return false;
    const usesPrivate = servers.some((s) => isPrivateDnsAddress(serverAddr(s)));
    const blocksPrivate = (template.routing?.rules || []).some(
      (r) =>
        r.enabled !== false &&
        r.outboundTag === 'blocked' &&
        Array.isArray(r.ip) &&
        r.ip.includes('geoip:private'),
    );
    return usesPrivate && blocksPrivate;
  }, [dns, servers, template.routing?.rules]);

  useEffect(() => {
    if (!serverModalOpen) return;
    const entry = editingServerIdx !== null ? servers[editingServerIdx] : null;
    serverForm.resetFields();
    serverForm.setFieldsValue(extractServerForm(entry));
  }, [serverModalOpen, editingServerIdx, servers, serverForm]);

  const toggleDns = (checked: boolean) => {
    mutateTemplate((draft) => {
      if (checked) {
        draft.dns = {
          tag: 'dns_inbound',
          queryStrategy: 'UseIP',
          disableCache: false,
          disableFallback: false,
          disableFallbackIfMatch: false,
          servers: ['1.1.1.1', '8.8.8.8'],
        };
      } else {
        delete draft.dns;
      }
    });
  };

  const patchDns = (patch: Partial<XrayDnsConfig>) => {
    mutateTemplate((draft) => {
      if (!draft.dns) return;
      draft.dns = { ...draft.dns, ...patch };
    });
  };

  const handleSaveServer = async () => {
    const vals = await serverForm.validateFields();
    const wire = buildServerWire(vals);
    mutateTemplate((draft) => {
      if (!draft.dns) return;
      if (!Array.isArray(draft.dns.servers)) draft.dns.servers = [];
      if (editingServerIdx === null) {
        draft.dns.servers.push(wire);
      } else {
        draft.dns.servers[editingServerIdx] = wire;
      }
    });
    setServerModalOpen(false);
    message.success(
      editingServerIdx === null
        ? tx('已添加 DNS 服务器', 'DNS server added')
        : tx('已更新 DNS 服务器', 'DNS server updated'),
    );
  };

  const moveServer = (idx: number, delta: number) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= servers.length) return;
    mutateTemplate((draft) => {
      const list = draft.dns?.servers;
      if (!list) return;
      const [item] = list.splice(idx, 1);
      list.splice(nextIdx, 0, item);
    });
  };

  const applyDnsPreset = (presetServers: string[], mode: 'append' | 'replace') => {
    mutateTemplate((draft) => {
      if (!draft.dns) {
        draft.dns = { tag: 'dns_inbound', queryStrategy: 'UseIP', servers: [] };
      }
      draft.dns.servers =
        mode === 'replace' ? [...presetServers] : [...(draft.dns.servers || []), ...presetServers];
    });
    setPresetsModalOpen(false);
    message.success(tx('已应用 DNS 预设', 'DNS preset applied'));
  };

  const hostRows = useMemo(() => {
    const hosts = dns?.hosts || {};
    return Object.entries(hosts).map(([domain, val]) => ({
      domain,
      values: Array.isArray(val) ? val : [String(val)],
    }));
  }, [dns?.hosts]);

  const addHostMapping = () => {
    const key = newHostKey.trim();
    const vals = parseCommaList(newHostVals);
    if (!key || vals.length === 0) {
      message.warning(tx('请输入域名与映射 IP/目标', 'Please enter a domain and mapped IP/target'));
      return;
    }
    mutateTemplate((draft) => {
      if (!draft.dns) return;
      if (!draft.dns.hosts) draft.dns.hosts = {};
      draft.dns.hosts[key] = vals.length === 1 ? vals[0] : vals;
    });
    setNewHostKey('');
    setNewHostVals('');
  };

  const serverColumns: ColumnsType<{ entry: XrayDnsServerEntry; __idx: number }> = [
    {
      title: tx('顺序', 'Order'),
      width: 95,
      render: (_, row) => (
        <Space size={2}>
          <Text type="secondary">#{row.__idx + 1}</Text>
          <Button
            type="text"
            size="small"
            icon={<ArrowUpOutlined />}
            disabled={row.__idx === 0}
            onClick={() => moveServer(row.__idx, -1)}
          />
          <Button
            type="text"
            size="small"
            icon={<ArrowDownOutlined />}
            disabled={row.__idx === servers.length - 1}
            onClick={() => moveServer(row.__idx, 1)}
          />
        </Space>
      ),
    },
    {
      title: tx('DNS 地址', 'DNS Address'),
      render: (_, row) => {
        const addr = serverAddr(row.entry);
        return (
          <Space>
            <Text className="mono">{addr}</Text>
            {typeof row.entry === 'object' && row.entry.port && <Tag>:{row.entry.port}</Tag>}
            {typeof row.entry === 'object' && row.entry.tag && <Tag color="blue">{row.entry.tag}</Tag>}
          </Space>
        );
      },
    },
    {
      title: tx('作用域 / 期望 IP', 'Scope / Expected IPs'),
      render: (_, row) => {
        if (typeof row.entry === 'string') return <Text type="secondary">{tx('全局默认', 'Global default')}</Text>;
        const parts: string[] = [];
        if (row.entry.domains?.length) parts.push(`${tx('域名', 'Domains')}:${row.entry.domains.join(',')}`);
        const exp = row.entry.expectedIPs || row.entry.expectIPs;
        if (exp?.length) parts.push(`${tx('期望IP', 'ExpectedIPs')}:${exp.join(',')}`);
        if (row.entry.queryStrategy) parts.push(row.entry.queryStrategy);
        return <Text type="secondary">{parts.join(' | ') || tx('默认参数', 'Default options')}</Text>;
      },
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
              setEditingServerIdx(row.__idx);
              setServerModalOpen(true);
            }}
          >
            {tx('编辑', 'Edit')}
          </Button>
          <Popconfirm
            title={tx('删除该 DNS 服务器？', 'Delete this DNS server?')}
            onConfirm={() =>
              mutateTemplate((draft) => {
                draft.dns?.servers?.splice(row.__idx, 1);
              })
            }
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const serverRows = useMemo(
    () => servers.map((entry, idx) => ({ entry, __idx: idx })),
    [servers],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
        <Space>
          <Text strong>{tx('启用节点内置 Xray DNS 模块', 'Enable Built-in Xray DNS Module')}</Text>
          <Switch checked={Boolean(dns)} onChange={toggleDns} />
        </Space>
        <Space>
          <Text strong>{tx(`FakeDNS 虚拟 IP 池 (${fakedns.length})`, `FakeDNS Virtual IP Pool (${fakedns.length})`)}</Text>
          <Switch
            checked={Boolean(template.fakedns && template.fakedns.length > 0)}
            onChange={(checked) =>
              mutateTemplate((draft) => {
                if (checked) {
                  draft.fakedns = [{ ipPool: '198.18.0.0/15', poolSize: 65535 }];
                } else {
                  delete draft.fakedns;
                }
              })
            }
          />
        </Space>
      </Space>

      {hasPrivateDnsBlockedConflict && (
        <Alert
          type="warning"
          showIcon
          title={tx(
            '检测到 DNS 服务器包含内网地址（如 localhost / 127.0.0.1），且路由规则存在 geoip:private -> blocked。若出站域名需要内网 DNS 解析，请确认路由规则顺序或对 dns.tag 放行直连。',
            'A private DNS server address (e.g. localhost / 127.0.0.1) is configured while routing blocks geoip:private. Ensure routing rule order or allow direct traffic for dns.tag if needed.',
          )}
        />
      )}

      {!dns && (!template.fakedns || template.fakedns.length === 0) ? (
        <Empty
          description={tx(
            '当前未启用 Xray 内置 DNS 与 FakeDNS，节点将使用系统默认解析。',
            'Built-in Xray DNS and FakeDNS are disabled; the node will use system DNS resolution.',
          )}
        />
      ) : (
        <Tabs
          type="card"
          items={[
            ...(dns
              ? [
                  {
                    key: 'servers',
                    label: tx(`DNS 服务器 (${servers.length})`, `DNS Servers (${servers.length})`),
                    children: (
                      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                        <Space wrap>
                          <Button
                            type="primary"
                            icon={<PlusOutlined />}
                            onClick={() => {
                              setEditingServerIdx(null);
                              setServerModalOpen(true);
                            }}
                          >
                            {tx('添加 DNS 服务器', 'Add DNS Server')}
                          </Button>
                          <Button
                            icon={<ThunderboltOutlined />}
                            onClick={() => setPresetsModalOpen(true)}
                          >
                            {tx(
                              '从 DNS 预设导入 (Cloudflare / Google / AdGuard)',
                              'Import from DNS Presets (Cloudflare / Google / AdGuard)',
                            )}
                          </Button>
                        </Space>

                        <Table
                          rowKey="__idx"
                          size="small"
                          scroll={{ x: 660 }}
                          columns={serverColumns}
                          dataSource={serverRows}
                          pagination={false}
                          locale={{ emptyText: <Empty description={tx('暂无 DNS 服务器', 'No DNS servers configured')} /> }}
                        />
                      </Space>
                    ),
                  },
                  {
                    key: 'settings',
                    label: tx('DNS 全局设置', 'Global DNS Settings'),
                    children: (
                      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                        <div className="mcui-form-grid-3">
                          <div className="mcui-field">
                            <Text className="mcui-field-label">
                              {tx('DNS 路由入站 Tag (dns.tag)', 'DNS Routing Inbound Tag (dns.tag)')}
                            </Text>
                            <Input
                              value={dns.tag || 'dns_inbound'}
                              onChange={(e) => patchDns({ tag: e.target.value })}
                            />
                          </div>
                          <div className="mcui-field">
                            <Text className="mcui-field-label">
                              {tx('查询策略 (queryStrategy)', 'Query Strategy (queryStrategy)')}
                            </Text>
                            <Select
                              style={{ width: '100%' }}
                              value={dns.queryStrategy || 'UseIP'}
                              options={DNS_QUERY_STRATEGIES.map((v) => ({ value: v, label: v }))}
                              onChange={(v) => patchDns({ queryStrategy: v })}
                            />
                          </div>
                          <div className="mcui-field">
                            <Text className="mcui-field-label">
                              {tx('EDNS Client IP (clientIp，可选)', 'EDNS Client IP (clientIp, optional)')}
                            </Text>
                            <Input
                              placeholder={tx('如 114.114.114.114', 'e.g. 114.114.114.114')}
                              value={dns.clientIp || ''}
                              onChange={(e) => patchDns({ clientIp: e.target.value })}
                            />
                          </div>
                        </div>

                        <Space wrap size="large">
                          <Space>
                            <Switch
                              checked={Boolean(dns.disableCache)}
                              onChange={(v) => patchDns({ disableCache: v })}
                            />
                            <Text>{tx('禁用缓存 (disableCache)', 'Disable Cache (disableCache)')}</Text>
                          </Space>
                          <Space>
                            <Switch
                              checked={Boolean(dns.disableFallback)}
                              onChange={(v) => patchDns({ disableFallback: v })}
                            />
                            <Text>{tx('禁用回落 (disableFallback)', 'Disable Fallback (disableFallback)')}</Text>
                          </Space>
                          <Space>
                            <Switch
                              checked={Boolean(dns.disableFallbackIfMatch)}
                              onChange={(v) => patchDns({ disableFallbackIfMatch: v })}
                            />
                            <Text>{tx('域名命中即不回落', 'Disable Fallback If Matched')}</Text>
                          </Space>
                          <Space>
                            <Switch
                              checked={Boolean(dns.enableParallelQuery)}
                              onChange={(v) => patchDns({ enableParallelQuery: v })}
                            />
                            <Text>{tx('并发查询', 'Parallel Query')}</Text>
                          </Space>
                          <Space>
                            <Switch
                              checked={Boolean(dns.useSystemHosts)}
                              onChange={(v) => patchDns({ useSystemHosts: v })}
                            />
                            <Text>{tx('使用系统 Hosts', 'Use System Hosts')}</Text>
                          </Space>
                          <Space>
                            <Switch
                              checked={Boolean(dns.serveStale)}
                              onChange={(v) => patchDns({ serveStale: v })}
                            />
                            <Text>ServeStale</Text>
                          </Space>
                        </Space>
                      </Space>
                    ),
                  },
                  {
                    key: 'hosts',
                    label: tx(`静态 Hosts (${hostRows.length})`, `Static Hosts (${hostRows.length})`),
                    children: (
                      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                        <Space wrap>
                          <Input
                            placeholder={tx('域名或 geosite，如 dns.google', 'Domain or geosite, e.g. dns.google')}
                            value={newHostKey}
                            onChange={(e) => setNewHostKey(e.target.value)}
                            style={{ width: 220 }}
                          />
                          <Input
                            placeholder={tx('映射 IP 或域名，多个逗号分隔', 'Mapped IP or domain, comma-separated')}
                            value={newHostVals}
                            onChange={(e) => setNewHostVals(e.target.value)}
                            style={{ width: 260 }}
                          />
                          <Button type="primary" icon={<PlusOutlined />} onClick={addHostMapping}>
                            {tx('添加 Hosts', 'Add Hosts')}
                          </Button>
                        </Space>

                        <Table
                          rowKey="domain"
                          size="small"
                          pagination={false}
                          dataSource={hostRows}
                          columns={[
                            { title: tx('域名 / Rule', 'Domain / Rule'), dataIndex: 'domain', width: 240 },
                            {
                              title: tx('映射目标', 'Mapped Targets'),
                              render: (_, row) => (
                                <Space wrap>
                                  {row.values.map((v) => (
                                    <Tag key={v}>{v}</Tag>
                                  ))}
                                </Space>
                              ),
                            },
                            {
                              title: tx('操作', 'Actions'),
                              width: 90,
                              render: (_, row) => (
                                <Button
                                  type="link"
                                  size="small"
                                  danger
                                  onClick={() =>
                                    mutateTemplate((draft) => {
                                      if (draft.dns?.hosts) delete draft.dns.hosts[row.domain];
                                    })
                                  }
                                >
                                  {tx('删除', 'Delete')}
                                </Button>
                              ),
                            },
                          ]}
                        />
                      </Space>
                    ),
                  },
                ]
              : []),
            ...(template.fakedns && template.fakedns.length > 0
              ? [
                  {
                    key: 'fakedns',
                    label: `FakeDNS (${fakedns.length})`,
                    children: (
                      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                        <Button
                          size="small"
                          icon={<PlusOutlined />}
                          onClick={() =>
                            mutateTemplate((draft) => {
                              if (!Array.isArray(draft.fakedns)) draft.fakedns = [];
                              draft.fakedns.push({ ipPool: 'fc00::/18', poolSize: 65535 });
                            })
                          }
                        >
                          {tx('添加 IPv6 FakeDNS 池', 'Add IPv6 FakeDNS Pool')}
                        </Button>
                        <Table<XrayFakeDnsEntry>
                          rowKey={(_, idx) => String(idx)}
                          size="small"
                          pagination={false}
                          dataSource={fakedns}
                          columns={[
                            {
                              title: 'IP Pool (CIDR)',
                              render: (_, row, idx) => (
                                <Input
                                  value={row.ipPool}
                                  onChange={(e) =>
                                    mutateTemplate((draft) => {
                                      if (draft.fakedns?.[idx]) draft.fakedns[idx].ipPool = e.target.value;
                                    })
                                  }
                                />
                              ),
                            },
                            {
                              title: 'Pool Size',
                              width: 180,
                              render: (_, row, idx) => (
                                <InputNumber
                                  min={1}
                                  style={{ width: '100%' }}
                                  value={row.poolSize}
                                  onChange={(v) =>
                                    mutateTemplate((draft) => {
                                      if (draft.fakedns?.[idx]) draft.fakedns[idx].poolSize = v ?? 65535;
                                    })
                                  }
                                />
                              ),
                            },
                            {
                              title: tx('操作', 'Actions'),
                              width: 90,
                              render: (_, __, idx) => (
                                <Button
                                  type="link"
                                  size="small"
                                  danger
                                  onClick={() =>
                                    mutateTemplate((draft) => {
                                      draft.fakedns?.splice(idx, 1);
                                      if (draft.fakedns && draft.fakedns.length === 0) {
                                        delete draft.fakedns;
                                      }
                                    })
                                  }
                                >
                                  {tx('删除', 'Delete')}
                                </Button>
                              ),
                            },
                          ]}
                        />
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}

      {/* DNS Server Modal */}
      <Modal
        open={serverModalOpen}
        title={
          editingServerIdx === null
            ? tx('添加 DNS 服务器', 'Add DNS Server')
            : tx('编辑 DNS 服务器', 'Edit DNS Server')
        }
        width={680}
        onCancel={() => setServerModalOpen(false)}
        onOk={handleSaveServer}
        okText={tx('保存', 'Save')}
        cancelText={tx('取消', 'Cancel')}
        destroyOnHidden
      >
        <Form form={serverForm} layout="vertical" size="middle">
          <div className="mcui-form-grid-2">
            <Form.Item
              label={tx('DNS 服务器地址 (address)', 'DNS Server Address (address)')}
              name="address"
              rules={[{ required: true, message: tx('请输入 DNS 地址', 'Please enter DNS address') }]}
            >
              <Input
                placeholder={tx(
                  '1.1.1.1 或 https://dns.google/dns-query 或 localhost',
                  '1.1.1.1 or https://dns.google/dns-query or localhost',
                )}
              />
            </Form.Item>
            <Form.Item label={tx('端口 (port)', 'Port (port)')} name="port">
              <InputNumber min={1} max={65535} style={{ width: '100%' }} placeholder="53" />
            </Form.Item>
            <Form.Item label={tx('查询策略 (queryStrategy)', 'Query Strategy (queryStrategy)')} name="queryStrategy">
              <Select options={DNS_QUERY_STRATEGIES.map((v) => ({ value: v, label: v }))} />
            </Form.Item>
            <Form.Item label={tx('出站路由标识 (tag，可选)', 'Outbound Routing Tag (tag, optional)')} name="tag">
              <Input placeholder={tx('供 routing.inboundTag 匹配', 'For routing.inboundTag matching')} />
            </Form.Item>
            <Form.Item label={tx('clientIP (可选)', 'clientIP (optional)')} name="clientIP">
              <Input placeholder="EDNS Client Subnet" />
            </Form.Item>
            <Form.Item label={tx('超时 (timeoutMs)', 'Timeout (timeoutMs)')} name="timeoutMs">
              <InputNumber min={100} style={{ width: '100%' }} placeholder="4000" />
            </Form.Item>
          </div>

          <Form.Item label={tx('仅对该域名列表生效 (domains，可选)', 'Domains Scope (domains, optional)')} name="domains">
            <Select
              mode="tags"
              options={[...domainsOptions, ...blockDomainsOptions]}
              placeholder={tx('例如 geosite:cn', 'e.g. geosite:cn')}
            />
          </Form.Item>

          <div className="mcui-form-grid-2">
            <Form.Item label={tx('期望返回 IP (expectedIPs，可选)', 'Expected IPs (expectedIPs, optional)')} name="expectedIPs">
              <Select mode="tags" options={ipsOptions} placeholder={tx('如 geoip:cn', 'e.g. geoip:cn')} />
            </Form.Item>
            <Form.Item label={tx('排除返回 IP (unexpectedIPs，可选)', 'Unexpected IPs (unexpectedIPs, optional)')} name="unexpectedIPs">
              <Select mode="tags" options={ipsOptions} placeholder={tx('如 geoip:private', 'e.g. geoip:private')} />
            </Form.Item>
          </div>

          <Space wrap size="large">
            <Form.Item label="skipFallback" name="skipFallback" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label="disableCache" name="disableCache" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label="finalQuery" name="finalQuery" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label="serveStale" name="serveStale" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>

      {/* DNS Presets Modal */}
      <Modal
        open={presetsModalOpen}
        title={tx('选择内置 DNS 快速预设', 'Select Built-in DNS Preset')}
        width={640}
        footer={null}
        onCancel={() => setPresetsModalOpen(false)}
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          {DNS_PRESETS.map((preset) => (
            <div
              key={preset.name}
              className="mcui-sub-card"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <Space size={6}>
                  <Text strong>{preset.name}</Text>
                  {preset.tags.map((t) => (
                    <Tag key={t} color="blue">
                      {t}
                    </Tag>
                  ))}
                </Space>
                <div style={{ marginTop: 4 }}>
                  <Text type="secondary" className="mono" style={{ fontSize: 12 }}>
                    {preset.servers.join(', ')}
                  </Text>
                </div>
              </div>
              <Space>
                <Button size="small" onClick={() => applyDnsPreset(preset.servers, 'append')}>
                  {tx('追加', 'Append')}
                </Button>
                <Button size="small" type="primary" onClick={() => applyDnsPreset(preset.servers, 'replace')}>
                  {tx('替换列表', 'Replace List')}
                </Button>
              </Space>
            </div>
          ))}
        </Space>
      </Modal>
    </Space>
  );
}
