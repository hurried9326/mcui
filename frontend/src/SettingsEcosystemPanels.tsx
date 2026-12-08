import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Collapse,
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
  ApiOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  KeyOutlined,
  PlusOutlined,
  SearchOutlined,
  SyncOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import {
  apiRequest,
  copyToClipboard,
  withBasePath,
  type APITokenItem,
  type CreatedAPIToken,
  type InboundItem,
  type LDAPSettings,
  type LDAPSyncReport,
  type LDAPTestResult,
} from './api';
import { useI18n } from './i18n';

interface OpenAPIOperation {
  summary?: string;
  tags?: string[];
  security?: Array<Record<string, string[]>>;
}

interface OpenAPISpec {
  info?: { title?: string; version?: string; description?: string };
  paths?: Record<string, Record<string, OpenAPIOperation>>;
}

export function APITokensAndDocsPanel() {
  const { tx } = useI18n();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [createdToken, setCreatedToken] = useState<CreatedAPIToken | null>(null);
  const [docSearch, setDocSearch] = useState('');
  const [form] = Form.useForm<{ name: string; scope: 'admin' | 'readonly' | 'monitor'; expiresInDays: number }>();

  const { data: tokens = [], isLoading } = useQuery({
    queryKey: ['api-tokens'],
    queryFn: () => apiRequest<APITokenItem[]>('/api/tokens'),
  });

  const { data: openApiSpec } = useQuery({
    queryKey: ['openapi-spec'],
    queryFn: async () => {
      const resp = await fetch(withBasePath('/api/openapi.json'), { credentials: 'same-origin' });
      if (resp.status === 401) {
        window.dispatchEvent(new CustomEvent('mcui:unauthorized'));
      }
      if (!resp.ok) throw new Error('failed to load OpenAPI spec');
      return (await resp.json()) as OpenAPISpec;
    },
  });

  const createMutation = useMutation({
    mutationFn: (v: { name: string; scope: 'admin' | 'readonly' | 'monitor'; expiresInDays: number }) =>
      apiRequest<CreatedAPIToken>('/api/tokens', { method: 'POST', body: JSON.stringify(v) }),
    onSuccess: (res) => {
      setCreateOpen(false);
      setCreatedToken(res);
      form.resetFields();
      qc.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (e: Error) => message.error(e.message),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      apiRequest<APITokenItem>(`/api/tokens/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-tokens'] }),
    onError: (e: Error) => message.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiRequest(`/api/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['api-tokens'] });
      message.success(tx('API Token 已删除', 'API token deleted'));
    },
    onError: (e: Error) => message.error(e.message),
  });

  const endpoints = useMemo(() => {
    const rows: Array<{ key: string; method: string; path: string; tag: string; scope: string; summary: string }> = [];
    const paths = openApiSpec?.paths || {};
    const q = docSearch.trim().toLowerCase();
    for (const [p, methods] of Object.entries(paths)) {
      for (const [m, op] of Object.entries(methods)) {
        const tag = op.tags?.[0] || 'General';
        const scope = op.security?.[0]?.bearerAuth?.[0] || 'public';
        const summary = op.summary || '';
        if (q && !`${m} ${p} ${tag} ${summary} ${scope}`.toLowerCase().includes(q)) continue;
        rows.push({
          key: `${m}:${p}`,
          method: m.toUpperCase(),
          path: p,
          tag,
          scope,
          summary,
        });
      }
    }
    return rows.sort((a, b) => a.tag.localeCompare(b.tag) || a.path.localeCompare(b.path));
  }, [openApiSpec, docSearch]);

  const scopeColor = (scope: string) => {
    if (scope === 'admin') return 'red';
    if (scope === 'readonly') return 'blue';
    if (scope === 'monitor') return 'green';
    return 'default';
  };

  const methodColor = (method: string) => {
    if (method === 'GET') return 'blue';
    if (method === 'POST') return 'green';
    if (method === 'PUT' || method === 'PATCH') return 'gold';
    if (method === 'DELETE') return 'red';
    return 'default';
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {createdToken && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setCreatedToken(null)}
          title={tx('API Token 已生成（仅展示一次，请立即妥善保存）', 'API Token Created (shown once — copy it now)')}
          description={
            <Space orientation="vertical" size={8} style={{ width: '100%', marginTop: 4 }}>
              <div className="code-box mono" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ wordBreak: 'break-all' }}>{createdToken.plaintext}</span>
                <Button
                  size="small"
                  type="primary"
                  icon={<CopyOutlined />}
                  onClick={async () => {
                    try {
                      await copyToClipboard(createdToken.plaintext);
                      message.success(tx('Token 已复制', 'Token copied'));
                    } catch (e) {
                      message.error(e instanceof Error ? e.message : tx('复制失败', 'Copy failed'));
                    }
                  }}
                >
                  {tx('复制', 'Copy')}
                </Button>
              </div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {tx('调用方式：', 'Usage: ')}
                <code className="mono">Authorization: Bearer {createdToken.plaintext}</code>
              </Typography.Text>
            </Space>
          }
        />
      )}

      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <KeyOutlined />
            <span>{tx('分作用域 API Token', 'Scoped API Tokens')}</span>
          </Space>
        }
        extra={
          <Button
            type="primary"
            size="small"
            icon={<PlusOutlined />}
            onClick={() => {
              form.setFieldsValue({ name: '', scope: 'readonly', expiresInDays: 90 });
              setCreateOpen(true);
            }}
          >
            {tx('新建 Token', 'New Token')}
          </Button>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
            {tx(
              '支持 admin（完整管理权限，不含改密与 2FA）、readonly（只读全部配置与统计）与 monitor（仅允许拉取概览与节点遥测），Token 仅以 SHA-256 哈希落库。',
              'Supports admin (full operational access, excluding password/2FA), readonly (all read endpoints), and monitor (overview & node telemetry only). Stored as SHA-256 hashes.',
            )}
          </Typography.Text>
          <Table
            rowKey="id"
            size="small"
            loading={isLoading}
            pagination={false}
            dataSource={tokens}
            locale={{ emptyText: tx('暂未创建 API Token', 'No API tokens yet') }}
            columns={[
              {
                title: tx('名称', 'Name'),
                dataIndex: 'name',
                render: (v: string, row: APITokenItem) => (
                  <Space size={6}>
                    <Typography.Text strong>{v}</Typography.Text>
                    <Typography.Text type="secondary" className="mono" style={{ fontSize: 12 }}>
                      {row.prefix}...
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: tx('作用域', 'Scope'),
                dataIndex: 'scope',
                width: 110,
                render: (v: string) => <Tag color={scopeColor(v)}>{v}</Tag>,
              },
              {
                title: tx('有效期', 'Expires'),
                dataIndex: 'expiresAt',
                width: 145,
                render: (v: number) =>
                  v > 0 ? <span className="mono">{dayjs(v).format('YYYY-MM-DD')}</span> : tx('永不过期', 'Never'),
              },
              {
                title: tx('最近使用', 'Last Used'),
                width: 170,
                render: (_, row: APITokenItem) =>
                  row.lastUsedAt > 0 ? (
                    <Tooltip title={row.lastUsedIp || ''}>
                      <span className="mono" style={{ fontSize: 12 }}>
                        {dayjs(row.lastUsedAt).format('MM-DD HH:mm')}
                      </span>
                    </Tooltip>
                  ) : (
                    <Typography.Text type="secondary">-</Typography.Text>
                  ),
              },
              {
                title: tx('启用', 'Enabled'),
                width: 72,
                render: (_, row: APITokenItem) => (
                  <Switch
                    size="small"
                    checked={row.enabled}
                    onChange={(checked) => toggleMutation.mutate({ id: row.id, enabled: checked })}
                  />
                ),
              },
              {
                title: tx('操作', 'Action'),
                width: 76,
                align: 'right',
                render: (_, row: APITokenItem) => (
                  <Popconfirm
                    title={tx('确认吊销并删除该 Token？', 'Revoke and delete this token?')}
                    onConfirm={() => deleteMutation.mutate(row.id)}
                  >
                    <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                ),
              },
            ]}
          />
        </Space>
      </Card>

      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <ApiOutlined />
            <span>{tx('OpenAPI 3.0 接口文档', 'OpenAPI 3.0 Reference')}</span>
          </Space>
        }
        extra={
          <Space size={8}>
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder={tx('搜索接口路径或标签', 'Filter paths or tags')}
              value={docSearch}
              onChange={(e) => setDocSearch(e.target.value)}
              style={{ width: 200 }}
            />
            <Button
              size="small"
              icon={<DownloadOutlined />}
              href={withBasePath('/api/openapi.json')}
              target="_blank"
              rel="noopener noreferrer"
            >
              openapi.json
            </Button>
          </Space>
        }
      >
        <Collapse
          size="small"
          defaultActiveKey={['endpoints']}
          items={[
            {
              key: 'endpoints',
              label: `${tx('REST 接口速查', 'REST Endpoints')} (${endpoints.length})`,
              children: (
                <Table
                  rowKey="key"
                  size="small"
                  pagination={{ pageSize: 12, hideOnSinglePage: true }}
                  dataSource={endpoints}
                  columns={[
                    {
                      title: tx('方法', 'Method'),
                      dataIndex: 'method',
                      width: 82,
                      render: (v: string) => <Tag color={methodColor(v)} style={{ marginInlineEnd: 0 }}>{v}</Tag>,
                    },
                    {
                      title: tx('路径', 'Path'),
                      dataIndex: 'path',
                      width: 260,
                      render: (v: string) => <span className="mono">{v}</span>,
                    },
                    {
                      title: tx('分组', 'Tag'),
                      dataIndex: 'tag',
                      width: 115,
                      render: (v: string) => <Tag style={{ marginInlineEnd: 0 }}>{v}</Tag>,
                    },
                    {
                      title: tx('所需权限', 'Scope'),
                      dataIndex: 'scope',
                      width: 96,
                      render: (v: string) => <Tag color={scopeColor(v)} style={{ marginInlineEnd: 0 }}>{v}</Tag>,
                    },
                    {
                      title: tx('说明', 'Summary'),
                      dataIndex: 'summary',
                      ellipsis: true,
                    },
                    {
                      title: 'cURL',
                      width: 68,
                      align: 'right',
                      render: (_, row) => (
                        <Tooltip title={tx('复制 cURL 示例', 'Copy cURL example')}>
                          <Button
                            size="small"
                            type="text"
                            icon={<CopyOutlined />}
                            onClick={async () => {
                              const url = `${window.location.origin}${withBasePath(row.path)}`;
                              const cmd = `curl -X ${row.method} "${url}" -H "Authorization: Bearer <TOKEN>"${
                                row.method !== 'GET' && row.method !== 'DELETE' ? ' -H "Content-Type: application/json" -d \'{}\'' : ''
                              }`;
                              try {
                                await copyToClipboard(cmd);
                                message.success(tx('cURL 命令已复制', 'cURL copied'));
                              } catch (e) {
                                message.error(e instanceof Error ? e.message : tx('复制失败', 'Copy failed'));
                              }
                            }}
                          />
                        </Tooltip>
                      ),
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={tx('创建 Scoped API Token', 'Create Scoped API Token')}
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createMutation.isPending}
        width={460}
      >
        <Form form={form} layout="vertical" onFinish={(v) => createMutation.mutate(v)} style={{ marginTop: 12 }}>
          <Form.Item
            name="name"
            label={tx('名称', 'Name')}
            rules={[{ required: true, message: tx('请输入 Token 名称', 'Token name is required') }]}
          >
            <Input placeholder={tx('例如：Prometheus 监控 / 自动化发卡脚本', 'e.g. Prometheus / Automation Bot')} />
          </Form.Item>
          <Form.Item name="scope" label={tx('权限作用域', 'Scope')}>
            <Select
              options={[
                { value: 'monitor', label: tx('monitor — 仅概览与节点监控', 'monitor — Overview & node telemetry only') },
                { value: 'readonly', label: tx('readonly — 只读全部配置与日志', 'readonly — Read-only access to all resources') },
                { value: 'admin', label: tx('admin — 完整管理权限', 'admin — Full management access') },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="expiresInDays"
            label={tx('有效天数（0 表示永不过期）', 'Expires in days (0 = never)')}
          >
            <InputNumber min={0} max={3650} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}

export function LDAPSyncPanel() {
  const { tx } = useI18n();
  const qc = useQueryClient();
  const [form] = Form.useForm<LDAPSettings>();
  const [testResult, setTestResult] = useState<LDAPTestResult | null>(null);

  const { data: settings, isLoading } = useQuery({
    queryKey: ['ldap-settings'],
    queryFn: () => apiRequest<LDAPSettings>('/api/settings/ldap'),
  });

  const { data: inbounds = [] } = useQuery({
    queryKey: ['inbounds'],
    queryFn: () => apiRequest<InboundItem[]>('/api/inbounds'),
  });

  useEffect(() => {
    if (settings) {
      form.setFieldsValue({ ...settings, clearBindPassword: false });
    }
  }, [settings, form]);

  const saveMutation = useMutation({
    mutationFn: (v: LDAPSettings) =>
      apiRequest<LDAPSettings>('/api/settings/ldap', { method: 'PUT', body: JSON.stringify(v) }),
    onSuccess: (res) => {
      qc.setQueryData(['ldap-settings'], res);
      form.setFieldsValue({ ...res, clearBindPassword: false });
      message.success(tx('LDAP 同步配置已保存', 'LDAP settings saved'));
    },
    onError: (e: Error) => message.error(e.message),
  });

  const testMutation = useMutation({
    mutationFn: () =>
      apiRequest<LDAPTestResult>('/api/settings/ldap/test', {
        method: 'POST',
        body: JSON.stringify(form.getFieldsValue()),
      }),
    onSuccess: (res) => {
      setTestResult(res);
      message.success(tx(`连接成功，匹配 ${res.matched} 条记录`, `Connected — matched ${res.matched} entries`));
    },
    onError: (e: Error) => {
      setTestResult(null);
      message.error(e.message);
    },
  });

  const syncMutation = useMutation({
    mutationFn: () => apiRequest<LDAPSyncReport>('/api/settings/ldap/sync', { method: 'POST', body: '{}' }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['ldap-settings'] });
      qc.invalidateQueries({ queryKey: ['clients'] });
      message.success(
        tx(
          `同步完成：扫描 ${r.scanned}，新建 ${r.created}，启用 ${r.enabled}，禁用 ${r.disabled}`,
          `Synced: scanned ${r.scanned}, created ${r.created}, enabled ${r.enabled}, disabled ${r.disabled}`,
        ),
      );
    },
    onError: (e: Error) => message.error(e.message),
  });

  const inboundOptions = useMemo(
    () =>
      inbounds.map((ib) => ({
        value: ib.id,
        label: `[${ib.nodeName || `Node #${ib.nodeId}`}] ${ib.remark} (${ib.protocol} :${ib.port})`,
      })),
    [inbounds],
  );

  return (
    <Card
      className="mcui-card"
      size="small"
      title={
        <Space size={8}>
          <TeamOutlined />
          <span>{tx('LDAP / LDAPS 目录用户同步', 'LDAP / LDAPS Directory Sync')}</span>
        </Space>
      }
      extra={
        <Space size={8}>
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            loading={testMutation.isPending}
            onClick={() => testMutation.mutate()}
          >
            {tx('测试连接', 'Test Connection')}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<SyncOutlined />}
            loading={syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
          >
            {tx('立即同步', 'Sync Now')}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        {settings && (settings.lastSyncAt > 0 || settings.lastSyncError) && (
          <Alert
            type={settings.lastSyncError ? 'error' : 'info'}
            showIcon
            title={
              settings.lastSyncError
                ? `${tx('最近同步失败', 'Last sync failed')}: ${settings.lastSyncError}`
                : `${tx('最近同步', 'Last sync')}: ${dayjs(settings.lastSyncAt).format('YYYY-MM-DD HH:mm:ss')} · ${settings.lastSyncSummary || ''}`
            }
          />
        )}

        {testResult && (
          <Alert
            type="success"
            showIcon
            closable
            onClose={() => setTestResult(null)}
            title={tx(`连接测试成功：匹配 ${testResult.matched} 个目录条目`, `Connection OK: ${testResult.matched} entries matched`)}
            description={
              testResult.samples.length > 0 ? (
                <Space size={[6, 6]} wrap>
                  {testResult.samples.map((s) => (
                    <Tag key={s} className="mono">
                      {s}
                    </Tag>
                  ))}
                </Space>
              ) : (
                tx('未提取到邮箱/用户名属性值，请检查 Email 属性名配置', 'No email attribute extracted — verify emailAttr')
              )
            }
          />
        )}

        <Form form={form} layout="vertical" disabled={isLoading} onFinish={(v) => saveMutation.mutate(v)}>
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 12 }}>
            <Form.Item name="enabled" label={tx('启用定时同步', 'Enable Periodic Sync')} valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
            <Form.Item name="useTls" label="LDAPS (TLS)" valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
            <Form.Item name="startTls" label="StartTLS" valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
            <Form.Item name="insecureSkipVerify" label={tx('跳过证书校验', 'Skip TLS Verify')} valuePropName="checked" style={{ marginBottom: 0 }}>
              <Switch />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px 150px', gap: 12 }}>
            <Form.Item name="host" label={tx('LDAP 服务器地址', 'LDAP Host')}>
              <Input placeholder="ldap.example.com" />
            </Form.Item>
            <Form.Item name="port" label={tx('端口', 'Port')}>
              <InputNumber min={1} max={65535} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="syncIntervalMinutes" label={tx('同步周期 (分钟)', 'Interval (min)')}>
              <InputNumber min={0} max={10080} style={{ width: '100%' }} />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="bindDn" label="Bind DN">
              <Input placeholder="cn=readonly,dc=example,dc=com" className="mono" />
            </Form.Item>
            <Form.Item name="bindPassword" label={tx('Bind 密码（留空保持不变）', 'Bind Password (leave blank to keep)')}>
              <Input.Password placeholder={settings?.bindPassword ? '********' : ''} />
            </Form.Item>
          </div>
          {settings?.bindPassword && (
            <Form.Item name="clearBindPassword" valuePropName="checked" style={{ marginTop: -8, marginBottom: 12 }}>
              <Checkbox>{tx('清除已保存的 Bind 密码', 'Clear saved Bind password')}</Checkbox>
            </Form.Item>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="baseDn" label="Base DN">
              <Input placeholder="ou=users,dc=example,dc=com" className="mono" />
            </Form.Item>
            <Form.Item name="userFilter" label={tx('用户过滤表达式', 'User Filter (RFC 4515)')}>
              <Input placeholder="(objectClass=inetOrgPerson)" className="mono" />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 12, alignItems: 'end' }}>
            <Form.Item name="emailAttr" label={tx('用户标识属性', 'Email / Username Attr')}>
              <Input placeholder="mail" className="mono" />
            </Form.Item>
            <Form.Item name="flagAttr" label={tx('启停标记属性 (可选)', 'Enable Flag Attr (optional)')}>
              <Input placeholder="vpnEnabled" className="mono" />
            </Form.Item>
            <Form.Item name="truthyValues" label={tx('真值列表', 'Truthy Values')}>
              <Input placeholder="true,1,yes,active" />
            </Form.Item>
            <Form.Item name="invertFlag" label={tx('反选标记', 'Invert')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '140px 140px auto auto', gap: 16, alignItems: 'end' }}>
            <Form.Item name="defaultTotalGB" label={tx('默认配额 (GB, 0=不限)', 'Default Quota (GB)')}>
              <InputNumber min={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="defaultExpiryDays" label={tx('默认有效天数 (0=永久)', 'Default Days (0=never)')}>
              <InputNumber min={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="autoCreate" label={tx('自动建号', 'Auto Create')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="autoDisable" label={tx('移除自动禁用', 'Auto Disable')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>

          <Form.Item
            name="defaultInboundIds"
            label={tx('新同步用户默认绑定的入站', 'Default Inbounds for New LDAP Clients')}
          >
            <Select mode="multiple" allowClear options={inboundOptions} placeholder={tx('选择要自动绑定的入站', 'Select inbounds to auto-bind')} />
          </Form.Item>

          <Button type="primary" htmlType="submit" loading={saveMutation.isPending}>
            {tx('保存 LDAP 设置', 'Save LDAP Settings')}
          </Button>
        </Form>
      </Space>
    </Card>
  );
}
