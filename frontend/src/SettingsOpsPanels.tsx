import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Divider,
  Form,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  AuditOutlined,
  BellOutlined,
  CloudUploadOutlined,
  DownloadOutlined,
  ImportOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SendOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import dayjs from 'dayjs';
import {
  apiDownload,
  apiRequest,
  apiUpload,
  getBasePath,
  type AuditLogItem,
  type BackupSettings,
  type Import3xUIReport,
  type NodeItem,
  type NotificationSettings,
  type RestoreReport,
  type SecuritySettings,
  type SubAccessLogItem,
  type User,
} from './api';

export function SecuritySettingsPanel({ user, onUserRefresh }: { user: User; onUserRefresh: () => void }) {
  const qc = useQueryClient();
  const [secForm] = Form.useForm<SecuritySettings>();
  const [totpSetup, setTotpSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [totpForm] = Form.useForm();
  const [disableForm] = Form.useForm();

  const { data: securitySettings, isLoading } = useQuery({
    queryKey: ['security-settings'],
    queryFn: () => apiRequest<SecuritySettings>('/api/settings/security'),
  });

  useEffect(() => {
    if (securitySettings) {
      secForm.setFieldsValue(securitySettings);
    }
  }, [securitySettings, secForm]);

  const saveSecurityMutation = useMutation({
    mutationFn: (values: SecuritySettings) =>
      apiRequest<SecuritySettings>('/api/settings/security', {
        method: 'PUT',
        body: JSON.stringify(values),
      }),
    onSuccess: (saved) => {
      qc.setQueryData(['security-settings'], saved);
      secForm.setFieldsValue(saved);
      const nextBase = saved.panelBasePath || '';
      if (!saved.panelBasePathLocked && nextBase !== getBasePath()) {
        message.success('面板安全路径已更新，正在跳转至新入口...');
        window.setTimeout(() => {
          window.location.assign(`${nextBase}/settings`);
        }, 400);
        return;
      }
      message.success('安全与订阅配置已保存');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const setupTotpMutation = useMutation({
    mutationFn: () => apiRequest<{ secret: string; uri: string }>('/api/auth/totp/setup', { method: 'POST' }),
    onSuccess: (data) => {
      setTotpSetup(data);
      totpForm.resetFields();
    },
    onError: (e: Error) => message.error(e.message),
  });

  const enableTotpMutation = useMutation({
    mutationFn: (v: { currentPassword: string; code: string }) =>
      apiRequest('/api/auth/totp/enable', {
        method: 'POST',
        body: JSON.stringify({ ...v, secret: totpSetup?.secret }),
      }),
    onSuccess: () => {
      setTotpSetup(null);
      message.success('2FA 两步验证已开启');
      onUserRefresh();
    },
    onError: (e: Error) => message.error(e.message),
  });

  const disableTotpMutation = useMutation({
    mutationFn: (v: { currentPassword: string; code: string }) =>
      apiRequest('/api/auth/totp/disable', {
        method: 'POST',
        body: JSON.stringify(v),
      }),
    onSuccess: () => {
      disableForm.resetFields();
      message.success('2FA 两步验证已关闭');
      onUserRefresh();
    },
    onError: (e: Error) => message.error(e.message),
  });

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <SafetyOutlined />
            <span>两步验证 (2FA / TOTP)</span>
            {user.totpEnabled ? <Tag color="success">已开启</Tag> : <Tag>未开启</Tag>}
          </Space>
        }
      >
        {!user.totpEnabled ? (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <Typography.Text type="secondary">
              开启后，管理员登录除密码外还需提供身份验证器（Google Authenticator / Bitwarden / 1Password 等）生成的 6 位动态码。
            </Typography.Text>
            {!totpSetup ? (
              <div>
                <Button type="primary" loading={setupTotpMutation.isPending} onClick={() => setupTotpMutation.mutate()}>
                  生成 2FA 密钥与二维码
                </Button>
              </div>
            ) : (
              <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                <div style={{ display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ padding: 10, background: '#fff', borderRadius: 10, border: '1px solid var(--mcui-border)' }}>
                    <QRCodeSVG value={totpSetup.uri} size={140} />
                  </div>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <Typography.Text strong>手动输入密钥 (Base32)：</Typography.Text>
                    <div className="code-box mono" style={{ marginTop: 6 }}>
                      {totpSetup.secret}
                    </div>
                  </div>
                </div>
                <Form form={totpForm} layout="vertical" onFinish={(v) => enableTotpMutation.mutate(v)}>
                  <div className="mcui-form-grid-2">
                    <Form.Item name="currentPassword" label="当前管理员密码" rules={[{ required: true }]}>
                      <Input.Password />
                    </Form.Item>
                    <Form.Item name="code" label="6 位动态验证码" rules={[{ required: true }]}>
                      <Input maxLength={6} placeholder="123456" />
                    </Form.Item>
                  </div>
                  <Space>
                    <Button type="primary" htmlType="submit" loading={enableTotpMutation.isPending}>
                      验证并开启 2FA
                    </Button>
                    <Button onClick={() => setTotpSetup(null)}>取消</Button>
                  </Space>
                </Form>
              </Space>
            )}
          </Space>
        ) : (
          <Form form={disableForm} layout="vertical" onFinish={(v) => disableTotpMutation.mutate(v)}>
            <Alert type="success" showIcon style={{ marginBottom: 12 }} title="当前账号已受 TOTP 两步验证保护。如需关闭，请验证密码与动态码。" />
            <div className="mcui-form-grid-2">
              <Form.Item name="currentPassword" label="当前管理员密码" rules={[{ required: true }]}>
                <Input.Password />
              </Form.Item>
              <Form.Item name="code" label="6 位动态验证码" rules={[{ required: true }]}>
                <Input maxLength={6} placeholder="123456" />
              </Form.Item>
            </div>
            <Button danger htmlType="submit" loading={disableTotpMutation.isPending}>
              关闭 2FA
            </Button>
          </Form>
        )}
      </Card>

      <Card
        className="mcui-card"
        size="small"
        loading={isLoading}
        title={
          <Space size={8}>
            <LockOutlined />
            <span>面板安全路径与独立订阅防护</span>
          </Space>
        }
      >
        <Form form={secForm} layout="vertical" onFinish={(v) => saveSecurityMutation.mutate(v)}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 14 }}
            title="自定义面板安全路径（如 /panel-9a3f）生效后，未携带该前缀访问面板入口将返回 404；Agent 隧道与订阅端点不受影响。订阅子路径默认 /sub，无论是否配置独立订阅域名均会沿用该子路径。如需物理隔离端口，可在启动主控时传入 -sub-addr :2096。"
          />
          <div className="mcui-form-grid-2">
            <Form.Item
              name="panelBasePath"
              label="面板自定义安全路径 (Base Path，留空为根路径 /)"
              extra={
                securitySettings?.panelBasePathLocked
                  ? '当前由主控启动参数 -base-path / MCUI_BASE_PATH 锁定，如需修改请调整启动参数后重启。'
                  : undefined
              }
            >
              <Input className="mono" placeholder="/panel-secret" disabled={!!securitySettings?.panelBasePathLocked} />
            </Form.Item>
            <Form.Item
              name="subPath"
              label="订阅子路径 (Sub Path，默认 /sub)"
              extra={
                securitySettings?.subPathLocked
                  ? '当前由主控启动参数 -sub-path / MCUI_SUB_PATH 锁定，如需修改请调整启动参数后重启。'
                  : '无论使用当前面板域名还是独立订阅域名，均使用此子路径（如 /sub 或 /s/feed）。'
              }
            >
              <Input className="mono" placeholder="/sub" disabled={!!securitySettings?.subPathLocked} />
            </Form.Item>
          </div>
          <Form.Item name="subBaseUrl" label="独立订阅域名 / 入口地址 (留空则使用当前面板域名)">
            <Input className="mono" placeholder="https://sub.example.com:2096" />
          </Form.Item>
          <div className="mcui-form-grid-2">
            <Form.Item name="subRateLimitPerMin" label="订阅访问限流 (次/分钟，0 为不限)">
              <InputNumber min={0} max={10000} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="subLogEnabled" label="记录订阅访问日志" valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>
          <Button type="primary" htmlType="submit" loading={saveSecurityMutation.isPending}>
            保存安全设置
          </Button>
        </Form>
      </Card>
    </Space>
  );
}

export function NotificationSettingsPanel() {
  const qc = useQueryClient();
  const [form] = Form.useForm<NotificationSettings>();

  const { data: settings, isLoading } = useQuery({
    queryKey: ['notification-settings'],
    queryFn: () => apiRequest<NotificationSettings>('/api/settings/notifications'),
  });

  useEffect(() => {
    if (settings) {
      form.setFieldsValue(settings);
    }
  }, [settings, form]);

  const saveMutation = useMutation({
    mutationFn: (values: NotificationSettings) =>
      apiRequest<NotificationSettings>('/api/settings/notifications', {
        method: 'PUT',
        body: JSON.stringify(values),
      }),
    onSuccess: (saved) => {
      qc.setQueryData(['notification-settings'], saved);
      message.success('告警通知与 Bot 设置已保存');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const testMutation = useMutation({
    mutationFn: () => apiRequest('/api/settings/notifications/test', { method: 'POST' }),
    onSuccess: () => message.success('测试通知已发送，请查收'),
    onError: (e: Error) => message.error(e.message),
  });

  return (
    <Card
      className="mcui-card"
      size="small"
      loading={isLoading}
      title={
        <Space size={8}>
          <BellOutlined />
          <span>统一告警通知与 Telegram Bot 运维</span>
        </Space>
      }
      extra={
        <Button size="small" icon={<SendOutlined />} loading={testMutation.isPending} onClick={() => testMutation.mutate()}>
          发送测试告警
        </Button>
      }
    >
      <Form form={form} layout="vertical" onFinish={(v) => saveMutation.mutate(v)}>
        <Typography.Text strong>告警事件开关</Typography.Text>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, marginTop: 8, marginBottom: 14 }}>
          <Form.Item name="onNodeOffline" label="节点离线 / 恢复" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
          <Form.Item name="onCoreCrash" label="内核异常退出" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
          <Form.Item name="onClientQuota" label="客户端 80%/100% 流量" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
          <Form.Item name="onCertExpiry" label="证书临期 / 续期失败" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
          <Form.Item name="onLoginAlert" label="异常登录 / 新 IP 登录" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
        </div>

        <Divider style={{ margin: '12px 0' }} />
        <Space size={16} align="center" style={{ marginBottom: 8 }}>
          <Typography.Text strong>Telegram Bot 通道</Typography.Text>
          <Form.Item name="telegramEnabled" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch checkedChildren="告警开" unCheckedChildren="告警关" />
          </Form.Item>
          <Form.Item name="telegramBotOps" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch checkedChildren="交互命令开" unCheckedChildren="交互命令关" />
          </Form.Item>
        </Space>
        <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 10 }}>
          开启交互命令后，仅允许下方 Chat ID 发送 /status、/traffic、/restart、/renew、/sub 指令。
        </Typography.Text>
        <div className="mcui-form-grid-2">
          <Form.Item name="telegramBotToken" label="Bot Token">
            <Input.Password placeholder="123456:ABC-DEF..." />
          </Form.Item>
          <Form.Item name="telegramChatIds" label="管理员 Chat ID (多个用逗号分隔)">
            <Input className="mono" placeholder="123456789,-1001234567890" />
          </Form.Item>
        </div>

        <Divider style={{ margin: '12px 0' }} />
        <Space size={16} align="center" style={{ marginBottom: 8 }}>
          <Typography.Text strong>Webhook 通道</Typography.Text>
          <Form.Item name="webhookEnabled" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
        </Space>
        <div className="mcui-form-grid-2">
          <Form.Item name="webhookUrl" label="Webhook URL">
            <Input placeholder="https://hooks.example.com/mcui" />
          </Form.Item>
          <Form.Item name="webhookSecret" label="签名密钥 (可选, X-MCUI-Signature)">
            <Input.Password placeholder="留空不签名" />
          </Form.Item>
        </div>

        <Divider style={{ margin: '12px 0' }} />
        <Space size={16} align="center" style={{ marginBottom: 8 }}>
          <Typography.Text strong>Email (SMTP) 通道</Typography.Text>
          <Form.Item name="emailEnabled" valuePropName="checked" style={{ marginBottom: 0 }}>
            <Switch />
          </Form.Item>
        </Space>
        <div className="mcui-form-grid-2">
          <Form.Item name="smtpHost" label="SMTP 服务器">
            <Input placeholder="smtp.example.com" />
          </Form.Item>
          <Form.Item name="smtpPort" label="SMTP 端口 (465 为隐式 TLS)">
            <InputNumber min={1} max={65535} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="smtpUsername" label="SMTP 用户名">
            <Input />
          </Form.Item>
          <Form.Item name="smtpPassword" label="SMTP 密码 / 授权码">
            <Input.Password />
          </Form.Item>
          <Form.Item name="smtpFrom" label="发件人地址">
            <Input placeholder="mcui@example.com" />
          </Form.Item>
          <Form.Item name="smtpTo" label="收件人地址 (多个用逗号分隔)">
            <Input placeholder="ops@example.com" />
          </Form.Item>
        </div>

        <Button type="primary" htmlType="submit" loading={saveMutation.isPending}>
          保存通知配置
        </Button>
      </Form>
    </Card>
  );
}

export function BackupMigrationPanel() {
  const qc = useQueryClient();
  const [exportPass, setExportPass] = useState('');
  const [exporting, setExporting] = useState(false);
  const [restorePass, setRestorePass] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreReport, setRestoreReport] = useState<RestoreReport | null>(null);
  const [restoring, setRestoring] = useState(false);

  const [xuiFile, setXuiFile] = useState<File | null>(null);
  const [xuiNodeId, setXuiNodeId] = useState<number | undefined>(undefined);
  const [xuiCore, setXuiCore] = useState<'xray' | 'sing-box'>('xray');
  const [xuiImporting, setXuiImporting] = useState(false);
  const [xuiReport, setXuiReport] = useState<Import3xUIReport | null>(null);

  const [schedForm] = Form.useForm<BackupSettings>();
  const targetWatch = Form.useWatch('target', schedForm) ?? 's3';

  const { data: backupSettings, isLoading } = useQuery({
    queryKey: ['backup-settings'],
    queryFn: () => apiRequest<BackupSettings>('/api/backup/settings'),
  });

  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => apiRequest<NodeItem[]>('/api/nodes'),
  });

  useEffect(() => {
    if (backupSettings) {
      schedForm.setFieldsValue(backupSettings);
    }
  }, [backupSettings, schedForm]);

  const saveSchedMutation = useMutation({
    mutationFn: (v: BackupSettings) =>
      apiRequest<BackupSettings>('/api/backup/settings', {
        method: 'PUT',
        body: JSON.stringify(v),
      }),
    onSuccess: (saved) => {
      qc.setQueryData(['backup-settings'], saved);
      message.success('定时远程备份配置已保存');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const runRemoteMutation = useMutation({
    mutationFn: () => apiRequest<{ file: string }>('/api/backup/run', { method: 'POST' }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['backup-settings'] });
      message.success(`远程备份成功: ${res.file}`);
    },
    onError: (e: Error) => message.error(e.message),
  });

  const handleExport = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await apiDownload('/api/backup/export', { passphrase: exportPass });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      message.success(`快照包已导出: ${filename}`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const handleRestore = async () => {
    if (!restoreFile) {
      message.warning('请先选择快照包文件');
      return;
    }
    setRestoring(true);
    try {
      const fd = new FormData();
      fd.append('file', restoreFile);
      if (restorePass) fd.append('passphrase', restorePass);
      const rep = await apiUpload<RestoreReport>('/api/backup/restore', fd);
      setRestoreReport(rep);
      qc.invalidateQueries();
      message.success('快照恢复完成，所有节点已标记待对账同步');
    } catch (e) {
      message.error(e instanceof Error ? e.message : '恢复失败');
    } finally {
      setRestoring(false);
    }
  };

  const handleImport3xUI = async () => {
    if (!xuiFile || !xuiNodeId) {
      message.warning('请选择目标节点并上传 x-ui.db 文件');
      return;
    }
    setXuiImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', xuiFile);
      fd.append('nodeId', String(xuiNodeId));
      fd.append('coreType', xuiCore);
      const rep = await apiUpload<Import3xUIReport>('/api/migration/3x-ui', fd);
      setXuiReport(rep);
      qc.invalidateQueries({ queryKey: ['inbounds'] });
      qc.invalidateQueries({ queryKey: ['clients'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
      message.success(`3x-ui 导入完成：入站 ${rep.inboundsImported} 个，客户端 ${rep.clientsImported} 个`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '导入失败');
    } finally {
      setXuiImporting(false);
    }
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <DownloadOutlined />
            <span>本地快照导出与恢复 (SQLite VACUUM INTO + ACME 证书)</span>
          </Space>
        }
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          <Space wrap>
            <Input.Password
              style={{ width: 260 }}
              placeholder="可选：AES-256-GCM 加密口令"
              value={exportPass}
              onChange={(e) => setExportPass(e.target.value)}
            />
            <Button type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={handleExport}>
              导出完整快照包
            </Button>
          </Space>

          <Divider style={{ margin: '6px 0' }} />

          <Space wrap align="center">
            <input
              type="file"
              accept=".tar.gz,.tgz,.bak"
              onChange={(e) => setRestoreFile(e.target.files?.[0] ?? null)}
            />
            <Input.Password
              style={{ width: 220 }}
              placeholder="解密口令 (未加密可留空)"
              value={restorePass}
              onChange={(e) => setRestorePass(e.target.value)}
            />
            <Button danger icon={<UploadOutlined />} loading={restoring} onClick={handleRestore}>
              恢复快照
            </Button>
          </Space>

          {restoreReport && (
            <Alert
              type="success"
              showIcon
              title={`恢复成功：节点 ${restoreReport.nodes} 台，入站 ${restoreReport.inbounds} 个，客户端 ${restoreReport.clients} 个，证书 ${restoreReport.certificates} 张${restoreReport.acmeRestored ? '（含 ACME 密钥目录）' : ''}`}
            />
          )}
        </Space>
      </Card>

      <Card
        className="mcui-card"
        size="small"
        loading={isLoading}
        title={
          <Space size={8}>
            <CloudUploadOutlined />
            <span>定时远程备份 (S3 / WebDAV / Telegram)</span>
          </Space>
        }
        extra={
          <Button size="small" loading={runRemoteMutation.isPending} onClick={() => runRemoteMutation.mutate()}>
            立即备份
          </Button>
        }
      >
        <Form form={schedForm} layout="vertical" onFinish={(v) => saveSchedMutation.mutate(v)}>
          <div className="mcui-form-grid-2-switch">
            <Form.Item name="schedule" label="定时周期">
              <Select
                options={[
                  { label: '关闭', value: 'off' },
                  { label: '每日一次', value: 'daily' },
                  { label: '每周一次', value: 'weekly' },
                ]}
              />
            </Form.Item>
            <Form.Item name="target" label="存储目标">
              <Select
                options={[
                  { label: 'S3 兼容对象存储 (R2 / MinIO / AWS)', value: 's3' },
                  { label: 'WebDAV', value: 'webdav' },
                  { label: 'Telegram Bot 文档', value: 'telegram' },
                ]}
              />
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>

          <Form.Item name="encryptPassphrase" label="远程快照加密口令 (强烈建议设置)">
            <Input.Password placeholder="留空不加密" />
          </Form.Item>

          {targetWatch === 's3' && (
            <div className="mcui-form-grid-2">
              <Form.Item name="s3Endpoint" label="S3 Endpoint">
                <Input placeholder="https://s3.amazonaws.com" />
              </Form.Item>
              <Form.Item name="s3Region" label="Region">
                <Input placeholder="us-east-1 / auto" />
              </Form.Item>
              <Form.Item name="s3Bucket" label="Bucket">
                <Input />
              </Form.Item>
              <Form.Item name="s3Prefix" label="目录前缀 (可选)">
                <Input placeholder="mcui-backups" />
              </Form.Item>
              <Form.Item name="s3AccessKey" label="Access Key ID">
                <Input />
              </Form.Item>
              <Form.Item name="s3SecretKey" label="Secret Access Key">
                <Input.Password />
              </Form.Item>
              <Form.Item name="s3PathStyle" label="使用 Path-Style 路径 (MinIO 推荐)" valuePropName="checked">
                <Switch />
              </Form.Item>
            </div>
          )}

          {targetWatch === 'webdav' && (
            <div className="mcui-form-grid-2">
              <Form.Item name="webdavUrl" label="WebDAV 目录 URL">
                <Input placeholder="https://dav.example.com/backups" />
              </Form.Item>
              <Form.Item name="webdavUsername" label="用户名">
                <Input />
              </Form.Item>
              <Form.Item name="webdavPassword" label="密码">
                <Input.Password />
              </Form.Item>
            </div>
          )}

          {targetWatch === 'telegram' && (
            <div className="mcui-form-grid-2">
              <Form.Item name="telegramBotToken" label="Bot Token">
                <Input.Password />
              </Form.Item>
              <Form.Item name="telegramChatId" label="目标 Chat ID">
                <Input className="mono" />
              </Form.Item>
            </div>
          )}

          {backupSettings?.lastBackupAt ? (
            <Descriptions size="small" column={{ xs: 1, sm: 2 }} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="上次备份时间">
                {dayjs(backupSettings.lastBackupAt).format('YYYY-MM-DD HH:mm:ss')}
              </Descriptions.Item>
              <Descriptions.Item label="上次备份文件">
                <span className="mono">{backupSettings.lastBackupFile || '-'}</span>
              </Descriptions.Item>
            </Descriptions>
          ) : null}
          {backupSettings?.lastBackupError && (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`最近一次远程备份失败: ${backupSettings.lastBackupError}`} />
          )}

          <Button type="primary" htmlType="submit" loading={saveSchedMutation.isPending}>
            保存远程备份设置
          </Button>
        </Form>
      </Card>

      <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <ImportOutlined />
            <span>从 3x-ui (x-ui.db) 一键迁移入站与客户端</span>
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            上传 3x-ui 的 SQLite 数据库文件（通常位于 /etc/x-ui/x-ui.db），自动导入 VLESS / VMess / Trojan / Shadowsocks 入站与客户端并建立绑定，端口冲突将自动跳过。
          </Typography.Text>
          <Space wrap>
            <Select
              style={{ width: 220 }}
              placeholder="选择目标节点"
              value={xuiNodeId}
              onChange={setXuiNodeId}
              options={nodes.map((n) => ({ label: `${n.name} (#${n.id})`, value: n.id }))}
            />
            <Select<'xray' | 'sing-box'>
              style={{ width: 130 }}
              value={xuiCore}
              onChange={setXuiCore}
              options={[
                { label: 'Xray', value: 'xray' },
                { label: 'sing-box', value: 'sing-box' },
              ]}
            />
            <input type="file" accept=".db,.sqlite,.sqlite3" onChange={(e) => setXuiFile(e.target.files?.[0] ?? null)} />
            <Button type="primary" icon={<ImportOutlined />} loading={xuiImporting} onClick={handleImport3xUI}>
              一键导入
            </Button>
          </Space>

          {xuiReport && (
            <Alert
              type="success"
              showIcon
              title={`导入完成：新增入站 ${xuiReport.inboundsImported}（跳过 ${xuiReport.inboundsSkipped}），新增客户端 ${xuiReport.clientsImported}（合并 ${xuiReport.clientsMerged}），建立绑定 ${xuiReport.bindingsCreated}`}
              description={
                xuiReport.warnings && xuiReport.warnings.length > 0 ? (
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {xuiReport.warnings.slice(0, 10).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                ) : undefined
              }
            />
          )}
        </Space>
      </Card>
    </Space>
  );
}

export function AuditLogsPanel() {
  const [view, setView] = useState<'audit' | 'sub'>('audit');

  const { data: auditData, isLoading: loadingAudit, refetch: refetchAudit } = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiRequest<{ items: AuditLogItem[]; total: number }>('/api/audit-logs?limit=100'),
    enabled: view === 'audit',
  });

  const { data: subLogs = [], isLoading: loadingSub, refetch: refetchSub } = useQuery({
    queryKey: ['all-sub-logs'],
    queryFn: () => apiRequest<SubAccessLogItem[]>('/api/sub-logs?limit=100'),
    enabled: view === 'sub',
  });

  return (
    <Card
      className="mcui-card"
      size="small"
      title={
        <Space size={8}>
          <AuditOutlined />
          <span>安全审计与订阅访问日志</span>
        </Space>
      }
      extra={
        <Space>
          <Segmented<'audit' | 'sub'>
            size="small"
            value={view}
            onChange={setView}
            options={[
              { label: '管理操作审计', value: 'audit' },
              { label: '订阅访问记录', value: 'sub' },
            ]}
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => (view === 'audit' ? refetchAudit() : refetchSub())}
          >
            刷新
          </Button>
        </Space>
      }
    >
      {view === 'audit' ? (
        <Table
          rowKey="id"
          size="small"
          loading={loadingAudit}
          pagination={{ pageSize: 15, hideOnSinglePage: true }}
          dataSource={auditData?.items ?? []}
          scroll={{ x: 760 }}
          columns={[
            {
              title: '时间',
              dataIndex: 'createdAt',
              width: 155,
              render: (v: number) => <span className="mono">{dayjs(v).format('YYYY-MM-DD HH:mm:ss')}</span>,
            },
            { title: '操作者', dataIndex: 'username', width: 100 },
            { title: '来源 IP', dataIndex: 'ip', width: 120, render: (v: string) => <span className="mono">{v}</span> },
            { title: '动作', dataIndex: 'action', width: 150, render: (v: string) => <Tag>{v}</Tag> },
            { title: '目标', dataIndex: 'target', width: 130, ellipsis: true },
            {
              title: '结果',
              dataIndex: 'success',
              width: 72,
              render: (ok: boolean) => <Tag color={ok ? 'success' : 'error'}>{ok ? '成功' : '失败'}</Tag>,
            },
            { title: '详情', dataIndex: 'detail', ellipsis: true },
          ]}
        />
      ) : (
        <Table
          rowKey="id"
          size="small"
          loading={loadingSub}
          pagination={{ pageSize: 15, hideOnSinglePage: true }}
          dataSource={subLogs}
          scroll={{ x: 760 }}
          columns={[
            {
              title: '时间',
              dataIndex: 'createdAt',
              width: 155,
              render: (v: number) => <span className="mono">{dayjs(v).format('YYYY-MM-DD HH:mm:ss')}</span>,
            },
            { title: '客户端', dataIndex: 'clientEmail', width: 140, ellipsis: true, render: (v: string) => v || '-' },
            { title: '来源 IP', dataIndex: 'ip', width: 125, render: (v: string) => <span className="mono">{v}</span> },
            { title: '格式', dataIndex: 'format', width: 85, render: (v: string) => <Tag>{v || 'base64'}</Tag> },
            {
              title: '状态',
              dataIndex: 'statusCode',
              width: 75,
              render: (v: number) => <Tag color={v === 200 ? 'success' : v === 429 ? 'warning' : 'error'}>{v}</Tag>,
            },
            { title: 'User-Agent', dataIndex: 'userAgent', ellipsis: true },
          ]}
        />
      )}
    </Card>
  );
}
