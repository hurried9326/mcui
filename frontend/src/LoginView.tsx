import { Alert, Button, Card, Form, Input, Tooltip, Typography, message } from 'antd';
import { LockOutlined, MoonOutlined, SafetyOutlined, SunOutlined, UserOutlined } from '@ant-design/icons';
import { useState } from 'react';
import { ApiError, apiRequest, type User } from './api';

interface LoginViewProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onSuccess: (user: User) => void;
}

export default function LoginView({ isDark, onToggleTheme, onSuccess }: LoginViewProps) {
  const [loading, setLoading] = useState(false);
  const [totpRequired, setTotpRequired] = useState(false);

  const handleFinish = async (values: { username: string; password: string; totpCode?: string }) => {
    setLoading(true);
    try {
      const res = await apiRequest<{ user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      onSuccess(res.user);
    } catch (err) {
      if (err instanceof ApiError && (err.obj as { totpRequired?: boolean } | undefined)?.totpRequired) {
        setTotpRequired(true);
        message.info('请输入两步验证（TOTP）6 位动态码');
      } else {
        message.error(err instanceof Error ? err.message : '登录失败');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        position: 'relative',
        background: 'radial-gradient(circle at 50% 0%, var(--mcui-login-glow) 0%, var(--mcui-bg) 68%)',
      }}
    >
      <div style={{ position: 'absolute', top: 20, right: 20 }}>
        <Tooltip title={isDark ? '切换浅色模式' : '切换深色模式'}>
          <Button
            shape="circle"
            icon={isDark ? <SunOutlined /> : <MoonOutlined />}
            onClick={onToggleTheme}
          />
        </Tooltip>
      </div>

      <Card
        className="mcui-card"
        style={{
          width: '100%',
          maxWidth: 400,
          borderRadius: 16,
          boxShadow: isDark ? '0 20px 48px rgba(0,0,0,0.48)' : '0 18px 42px rgba(15,23,42,0.08)',
        }}
        styles={{ body: { padding: '32px 28px 28px' } }}
      >
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <div
            style={{
              display: 'inline-flex',
              width: 46,
              height: 46,
              borderRadius: 12,
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: 19,
              color: '#fff',
              background: 'var(--mcui-accent-gradient)',
              boxShadow: '0 8px 18px -6px var(--mcui-accent-shadow)',
              marginBottom: 14,
            }}
          >
            M
          </div>
          <Typography.Title level={4} style={{ margin: '0 0 4px' }}>
            MCUI 分布式面板
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            轻量化多节点 · 零端口 Agent 集中控制面
          </Typography.Text>
        </div>

        <Form layout="vertical" autoComplete="on" onFinish={handleFinish} requiredMark={false}>
          <Form.Item name="username" rules={[{ required: true, message: '请输入管理员账号' }]}>
            <Input size="large" prefix={<UserOutlined />} placeholder="用户名" autoComplete="username" autoFocus />
          </Form.Item>
          <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password size="large" prefix={<LockOutlined />} placeholder="密码" autoComplete="current-password" />
          </Form.Item>
          {totpRequired && (
            <>
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 14 }}
                title="该账号已启用 2FA 两步验证，请输入身份验证器中的 6 位动态码。"
              />
              <Form.Item name="totpCode" rules={[{ required: true, message: '请输入 6 位动态验证码' }]}>
                <Input
                  size="large"
                  prefix={<SafetyOutlined />}
                  placeholder="6 位 TOTP 动态码"
                  maxLength={6}
                  autoComplete="one-time-code"
                  autoFocus
                />
              </Form.Item>
            </>
          )}
          <Button type="primary" htmlType="submit" size="large" block loading={loading} style={{ marginTop: 6, height: 42 }}>
            登 录
          </Button>
        </Form>
      </Card>
    </div>
  );
}
