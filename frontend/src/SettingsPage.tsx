import { useState } from 'react';
import { Alert, Button, Card, Descriptions, Form, Input, Space, Typography, message } from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { apiRequest, type User } from './api';

interface SettingsPageProps {
  user: User;
  onPasswordChanged: () => void;
}

export default function SettingsPage({ user, onPasswordChanged }: SettingsPageProps) {
  const [loading, setLoading] = useState(false);
  const [form] = Form.useForm();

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

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%', maxWidth: 620 }}>
      <div className="mcui-page-header">
        <div>
          <Typography.Title level={5} style={{ margin: '0 0 2px' }}>
            面板安全设置
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            管理主控面板登录账号与密码，修改后所有旧会话将立即失效
          </Typography.Text>
        </div>
      </div>

      <Card className="mcui-card" size="small" title="当前管理员信息">
        <Descriptions size="small" column={2}>
          <Descriptions.Item label="账号 ID">#{user.id}</Descriptions.Item>
          <Descriptions.Item label="当前用户名">
            <Typography.Text strong>{user.username}</Typography.Text>
          </Descriptions.Item>
        </Descriptions>
      </Card>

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
  );
}
