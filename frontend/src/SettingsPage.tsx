import { useState } from 'react';
import { Alert, Button, Card, Descriptions, Form, Input, Segmented, Space, Switch, Tabs, Tag, Typography, message } from 'antd';
import {
  ApiOutlined,
  AuditOutlined,
  BellOutlined,
  BgColorsOutlined,
  CheckOutlined,
  CloudDownloadOutlined,
  CloudUploadOutlined,
  DesktopOutlined,
  GlobalOutlined,
  MoonOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SunOutlined,
  SyncOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, type AgentUpdateSettings, type User } from './api';
import { useI18n, type Lang } from './i18n';
import { APITokensAndDocsPanel, LDAPSyncPanel } from './SettingsEcosystemPanels';
import {
  AuditLogsPanel,
  BackupMigrationPanel,
  NotificationSettingsPanel,
  SecuritySettingsPanel,
} from './SettingsOpsPanels';
import {
  DEFAULT_THEME_CONFIG,
  THEME_PALETTES,
  type ThemeConfig,
  type ThemeMode,
  type ThemeStyle,
} from './theme';

interface SettingsPageProps {
  user: User;
  themeConfig: ThemeConfig;
  onChangeTheme: (next: ThemeConfig) => void;
  onPasswordChanged: () => void;
  onUserUpdated?: (user: User) => void;
}

const STYLE_OPTIONS: Array<{ id: ThemeStyle; title: string; description: string }> = [
  { id: 'flat', title: '经典扁平', description: '干净克制、低视觉干扰的现代扁平风格' },
  { id: '3d', title: '精致微立体', description: '高光描边与柔和景深，卡片与控件更具层次触感' },
];

export default function SettingsPage({ user, themeConfig, onChangeTheme, onPasswordChanged, onUserUpdated }: SettingsPageProps) {
  const { lang, setLang, tx } = useI18n();
  const qc = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [form] = Form.useForm();

  const refreshMe = async () => {
    try {
      const updated = await apiRequest<User>('/api/auth/me');
      onUserUpdated?.(updated);
    } catch {
      // ignore
    }
  };

  const { data: agentUpdateSettings, isLoading: loadingUpdateSettings } = useQuery({
    queryKey: ['agent-update-settings'],
    queryFn: () => apiRequest<AgentUpdateSettings>('/api/settings/agent-update'),
  });

  const toggleDevMutation = useMutation({
    mutationFn: (checked: boolean) =>
      apiRequest<AgentUpdateSettings>('/api/settings/agent-update', {
        method: 'PUT',
        body: JSON.stringify({ agentUpdateCheckDev: checked }),
      }),
    onSuccess: (data) => {
      qc.setQueryData(['agent-update-settings'], data);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      message.success(data.agentUpdateCheckDev ? '已开启 Agent 开发版 (alpha) 检测' : '已切换为仅检测 Agent 稳定版');
    },
    onError: (e: Error) => message.error(e.message),
  });

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      const data = await apiRequest<AgentUpdateSettings>('/api/settings/agent-update?refresh=1');
      qc.setQueryData(['agent-update-settings'], data);
      qc.invalidateQueries({ queryKey: ['nodes'] });
      if (data.checkError) {
        message.warning(`检查完成，但获取发布信息异常: ${data.checkError}`);
      } else {
        message.success(data.latestAgentVersion ? `最新可用版本: ${data.latestAgentVersion}` : '已刷新版本信息');
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : '检查更新失败');
    } finally {
      setChecking(false);
    }
  };

  const onFinish = async (values: { currentPassword: string; newUsername: string; newPassword: string }) => {
    setLoading(true);
    try {
      await apiRequest('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      message.success('管理员凭据已更新，请重新登录');
      onPasswordChanged();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '修改失败');
    } finally {
      setLoading(false);
    }
  };

  const isDefaultTheme =
    themeConfig.mode === DEFAULT_THEME_CONFIG.mode &&
    themeConfig.style === DEFAULT_THEME_CONFIG.style &&
    themeConfig.palette === DEFAULT_THEME_CONFIG.palette;

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%', maxWidth: 920 }}>
      <div className="mcui-page-header">
        <div className="mcui-page-header-meta">
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            {tx('系统设置与运维中心', 'Settings & Operations Center')}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {tx(
              '外观与多语言、账号与 2FA 加固、告警与 Bot、API Token 与 OpenAPI、LDAP 同步、备份迁移以及审计日志',
              'Appearance & language, security & 2FA, notifications, API tokens & OpenAPI, LDAP sync, backups, and audit logs',
            )}
          </Typography.Text>
        </div>
      </div>

      <Tabs
        defaultActiveKey="general"
        items={[
          {
            key: 'general',
            label: (
              <Space size={6}>
                <BgColorsOutlined />
                <span>{tx('外观与常规', 'General')}</span>
              </Space>
            ),
            children: (
              <Space orientation="vertical" size={16} style={{ width: '100%', maxWidth: 680 }}>
                <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <BgColorsOutlined />
            <span>{tx('外观与语言', 'Appearance & Language')}</span>
          </Space>
        }
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            disabled={isDefaultTheme}
            onClick={() => {
              onChangeTheme({ ...DEFAULT_THEME_CONFIG });
              message.success(tx('已恢复默认外观', 'Restored default theme'));
            }}
          >
            {tx('恢复默认', 'Reset')}
          </Button>
        }
      >
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <Typography.Text strong>{tx('界面语言', 'Interface Language')}</Typography.Text>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                  {tx('切换控制面板中文 / 英文界面（订阅页同步支持双语）', 'Switch panel language between Chinese and English')}
                </Typography.Text>
              </div>
            </div>
            <Segmented<Lang>
              value={lang}
              onChange={(next) => setLang(next)}
              options={[
                { label: '简体中文', value: 'zh', icon: <GlobalOutlined /> },
                { label: 'English', value: 'en', icon: <GlobalOutlined /> },
              ]}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <Typography.Text strong>明暗模式</Typography.Text>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                  支持浅色、深色或自动跟随操作系统外观切换
                </Typography.Text>
              </div>
            </div>
            <Segmented<ThemeMode>
              value={themeConfig.mode}
              onChange={(mode) => onChangeTheme({ ...themeConfig, mode })}
              options={[
                { label: '浅色', value: 'light', icon: <SunOutlined /> },
                { label: '深色', value: 'dark', icon: <MoonOutlined /> },
                { label: '跟随系统', value: 'system', icon: <DesktopOutlined /> },
              ]}
            />
          </div>

          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              视觉风格
            </Typography.Text>
            <div className="mcui-theme-style-grid">
              {STYLE_OPTIONS.map((opt) => {
                const active = themeConfig.style === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    className={`mcui-theme-style-option ${active ? 'is-active' : ''}`}
                    onClick={() => onChangeTheme({ ...themeConfig, style: opt.id })}
                  >
                    <div className="mcui-theme-preview">
                      <div className={`mcui-theme-preview-card ${opt.id === '3d' ? 'is-3d' : ''}`}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 3,
                            background: 'var(--mcui-accent-gradient)',
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            flex: 1,
                            height: 6,
                            borderRadius: 3,
                            background: 'var(--mcui-border-strong)',
                            opacity: 0.55,
                          }}
                        />
                      </div>
                      <span className={`mcui-theme-preview-btn ${opt.id === '3d' ? 'is-3d' : ''}`} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <Typography.Text strong style={{ fontSize: 13.5 }}>
                          {opt.title}
                        </Typography.Text>
                        {active && (
                          <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                            当前使用
                          </Tag>
                        )}
                      </div>
                      <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 2 }}>
                        {opt.description}
                      </Typography.Text>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              配色方案
            </Typography.Text>
            <div className="mcui-palette-grid">
              {THEME_PALETTES.map((p) => {
                const active = themeConfig.palette === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    className={`mcui-palette-option ${active ? 'is-active' : ''}`}
                    onClick={() => onChangeTheme({ ...themeConfig, palette: p.id })}
                  >
                    <span className="mcui-palette-swatch" style={{ background: p.gradient }}>
                      {active && <CheckOutlined />}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <Typography.Text strong style={{ fontSize: 13, display: 'block', lineHeight: 1.25 }}>
                        {p.name}
                      </Typography.Text>
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: 11.5, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                      >
                        {p.description}
                      </Typography.Text>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </Space>
      </Card>

      <Card className="mcui-card" size="small" title="当前管理员信息">
        <Descriptions className="mcui-descriptions" size="small" column={{ xs: 1, sm: 2 }}>
          <Descriptions.Item label="账号 ID">#{user.id}</Descriptions.Item>
          <Descriptions.Item label="当前用户名">
            <Typography.Text strong>{user.username}</Typography.Text>
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Card
        className="mcui-card"
        size="small"
        loading={loadingUpdateSettings}
        title={
          <Space size={8}>
            <CloudDownloadOutlined />
            <span>Agent 更新检测设置</span>
          </Space>
        }
        extra={
          <Button size="small" icon={<SyncOutlined spin={checking} />} loading={checking} onClick={handleCheckNow}>
            立即检查更新
          </Button>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
            <div>
              <Typography.Text strong>Agent 更新是否检测开发版</Typography.Text>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                  开启后将同时检测 GitHub Release 中的 <span className="mono">-alpha</span> 开发版；关闭时仅检测稳定版。
                </Typography.Text>
              </div>
            </div>
            <Switch
              aria-label="Agent 更新是否检测开发版"
              checked={!!agentUpdateSettings?.agentUpdateCheckDev}
              loading={toggleDevMutation.isPending}
              onChange={(checked) => toggleDevMutation.mutate(checked)}
            />
          </div>
          <Descriptions className="mcui-descriptions" size="small" column={{ xs: 1, sm: 2 }}>
            <Descriptions.Item label="当前检测渠道">
              {agentUpdateSettings?.agentUpdateCheckDev ? (
                <Tag color="warning">稳定版 + 开发版 (alpha)</Tag>
              ) : (
                <Tag color="success">仅稳定版</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="最新可用版本">
              <span className="mono">{agentUpdateSettings?.latestAgentVersion || '-'}</span>
            </Descriptions.Item>
          </Descriptions>
          {agentUpdateSettings?.checkError && (
            <Alert type="warning" showIcon title={`最近一次 GitHub Release 检查失败: ${agentUpdateSettings.checkError}`} />
          )}
        </Space>
      </Card>
              </Space>
            ),
          },
          {
            key: 'security',
            label: (
              <Space size={6}>
                <SafetyCertificateOutlined />
                <span>账号与安全</span>
              </Space>
            ),
            children: (
              <Space orientation="vertical" size={16} style={{ width: '100%', maxWidth: 740 }}>
                <SecuritySettingsPanel user={user} onUserRefresh={refreshMe} />
                <Card
        className="mcui-card"
        size="small"
        title={
          <Space size={8}>
            <SafetyCertificateOutlined />
            <span>修改管理员账号与密码</span>
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            title="提交后系统会签发新的凭据哈希并吊销当前 Cookie 会话，你需要使用新密码重新登录。"
          />
          <Form
            form={form}
            layout="vertical"
            autoComplete="on"
            initialValues={{ newUsername: user.username }}
            onFinish={onFinish}
          >
            <Form.Item name="newUsername" label="管理员用户名" rules={[{ required: true, message: '请输入管理员用户名' }]}>
              <Input autoComplete="username" />
            </Form.Item>
            <Form.Item name="currentPassword" label="当前密码" rules={[{ required: true, message: '请输入当前密码' }]}>
              <Input.Password autoComplete="current-password" />
            </Form.Item>
            <Form.Item
              name="newPassword"
              label="新密码 (至少 6 位)"
              rules={[
                { required: true, message: '请输入新密码' },
                { min: 6, message: '密码至少 6 位' },
                {
                  validator: (_, value: string) =>
                    new TextEncoder().encode(value || '').length <= 72
                      ? Promise.resolve()
                      : Promise.reject(new Error('密码不能超过 72 字节')),
                },
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={loading}>
              保存并吊销旧会话
            </Button>
          </Form>
        </Space>
      </Card>
              </Space>
            ),
          },
          {
            key: 'notifications',
            label: (
              <Space size={6}>
                <BellOutlined />
                <span>告警与 Bot</span>
              </Space>
            ),
            children: <NotificationSettingsPanel />,
          },
          {
            key: 'backup',
            label: (
              <Space size={6}>
                <CloudUploadOutlined />
                <span>备份与迁移</span>
              </Space>
            ),
            children: <BackupMigrationPanel />,
          },
          {
            key: 'api',
            label: (
              <Space size={6}>
                <ApiOutlined />
                <span>{tx('API 与文档', 'API & OpenAPI')}</span>
              </Space>
            ),
            children: <APITokensAndDocsPanel />,
          },
          {
            key: 'ldap',
            label: (
              <Space size={6}>
                <TeamOutlined />
                <span>{tx('LDAP 同步', 'LDAP Sync')}</span>
              </Space>
            ),
            children: <LDAPSyncPanel />,
          },
          {
            key: 'audit',
            label: (
              <Space size={6}>
                <AuditOutlined />
                <span>{tx('审计与日志', 'Audit & Logs')}</span>
              </Space>
            ),
            children: <AuditLogsPanel />,
          },
        ]}
      />
    </Space>
  );
}
