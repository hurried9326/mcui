import {
  CloseCircleOutlined,
  CopyOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  AutoComplete,
  Button,
  Collapse,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { copyToClipboard, generateUUID, type XrayOutbound } from '../api';
import {
  ADDRESS_PORT_STRATEGY_OPTIONS,
  OUTBOUND_DOMAIN_STRATEGIES,
  OUTBOUND_PROTOCOL_OPTIONS,
  SS_METHODS,
  TCP_CONGESTION_OPTIONS,
  UTLS_FINGERPRINTS,
} from './constants';
import {
  buildOutboundFromForm,
  extractOutboundFormValues,
  makeUniqueTag,
} from './outboundAdapter';
import { parseShareLinkToOutbound } from './outboundLinkParser';
import type { OutboundFormValues } from './types';

const { Text } = Typography;

export interface OutboundModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  initialOutbound?: XrayOutbound | null;
  existingTags: string[];
  onCancel: () => void;
  onSave: (outbound: XrayOutbound) => void;
}

const STREAM_PROTOCOLS = new Set([
  'vless',
  'vmess',
  'trojan',
  'shadowsocks',
  'hysteria',
  'socks',
  'http',
]);

function createDefaultOutbound(): XrayOutbound {
  return {
    tag: 'proxy-out',
    protocol: 'vless',
    settings: {
      vnext: [
        {
          address: '',
          port: 443,
          users: [{ id: '', encryption: 'none', level: 0 }],
        },
      ],
    },
    streamSettings: {
      network: 'tcp',
      security: 'none',
    },
  };
}

export default function OutboundModal({
  open,
  mode,
  initialOutbound,
  existingTags,
  onCancel,
  onSave,
}: OutboundModalProps) {
  const [form] = Form.useForm<OutboundFormValues>();
  const [activeTab, setActiveTab] = useState<'form' | 'json'>('form');
  const [shareLinkInput, setShareLinkInput] = useState('');
  const [draftOutbound, setDraftOutbound] = useState<XrayOutbound>(createDefaultOutbound);
  const [jsonText, setJsonText] = useState('');

  const protocol = (Form.useWatch('protocol', form) || 'vless').toLowerCase();
  const network = Form.useWatch('network', form) || 'tcp';
  const security = Form.useWatch('security', form) || 'none';
  const tcpHeaderType = Form.useWatch('tcpHeaderType', form) || 'none';
  const freedomFragmentEnabled = Form.useWatch('freedomFragmentEnabled', form);
  const sockoptEnabled = Form.useWatch('sockoptEnabled', form);
  const sockoptHappyEyeballsEnabled = Form.useWatch('sockoptHappyEyeballsEnabled', form);
  const muxEnabled = Form.useWatch('muxEnabled', form);
  const currentTag = Form.useWatch('tag', form);

  const originalTag = mode === 'edit' ? initialOutbound?.tag : undefined;

  const conflictTags = useMemo(() => {
    const set = new Set(existingTags);
    if (originalTag) set.delete(originalTag);
    return set;
  }, [existingTags, originalTag]);

  const dialerOptions = useMemo(
    () =>
      existingTags
        .filter((t) => t && t !== 'mcui-api' && t !== currentTag && t !== originalTag)
        .map((t) => ({ value: t, label: t })),
    [existingTags, currentTag, originalTag],
  );

  useEffect(() => {
    if (!open) return;
    setShareLinkInput('');
    setActiveTab('form');
    const base: XrayOutbound = initialOutbound
      ? (JSON.parse(JSON.stringify(initialOutbound)) as XrayOutbound)
      : {
          ...createDefaultOutbound(),
          tag: makeUniqueTag('proxy-out', existingTags),
        };
    setDraftOutbound(base);
    setJsonText(JSON.stringify(base, null, 2));
    form.resetFields();
    form.setFieldsValue(extractOutboundFormValues(base));
  }, [open, initialOutbound, existingTags, form]);

  const handleParseShareLink = () => {
    const raw = shareLinkInput.trim();
    if (!raw) {
      message.warning('请先粘贴分享链接');
      return;
    }
    try {
      const preferredTag = mode === 'edit' && currentTag?.trim() ? currentTag.trim() : undefined;
      const parsed = parseShareLinkToOutbound(raw, preferredTag);
      if (mode === 'add' && conflictTags.has(parsed.tag)) {
        parsed.tag = makeUniqueTag(parsed.tag, conflictTags);
      }
      setDraftOutbound(parsed);
      setJsonText(JSON.stringify(parsed, null, 2));
      form.resetFields();
      form.setFieldsValue(extractOutboundFormValues(parsed));
      const hasFinalmask = Boolean((parsed.streamSettings as Record<string, any> | undefined)?.finalmask);
      message.success(
        hasFinalmask
          ? `已解析为 ${parsed.protocol.toUpperCase()} (${parsed.tag})，含 finalmask 参数`
          : `已解析为 ${parsed.protocol.toUpperCase()} (${parsed.tag})`,
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : '分享链接解析失败');
    }
  };

  const handleTabChange = (nextKey: string) => {
    const target = nextKey as 'form' | 'json';
    if (target === 'json' && activeTab === 'form') {
      try {
        const out = buildOutboundFromForm(form.getFieldsValue(true), draftOutbound);
        setDraftOutbound(out);
        setJsonText(JSON.stringify(out, null, 2));
      } catch (err) {
        message.error(err instanceof Error ? err.message : '表单中存在无效 JSON 片段');
        return;
      }
    } else if (target === 'form' && activeTab === 'json') {
      try {
        const parsed = JSON.parse(jsonText) as XrayOutbound;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('JSON 必须是出站对象');
        }
        setDraftOutbound(parsed);
        form.resetFields();
        form.setFieldsValue(extractOutboundFormValues(parsed));
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'JSON 解析失败');
        return;
      }
    }
    setActiveTab(target);
  };

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(jsonText);
      setJsonText(JSON.stringify(parsed, null, 2));
    } catch {
      message.error('JSON 格式无效，无法格式化');
    }
  };

  const handleApplyJsonToForm = () => {
    try {
      const parsed = JSON.parse(jsonText) as XrayOutbound;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON 必须是出站对象');
      }
      setDraftOutbound(parsed);
      form.resetFields();
      form.setFieldsValue(extractOutboundFormValues(parsed));
      setActiveTab('form');
      message.success('已从 JSON 同步到表单');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'JSON 解析失败');
    }
  };

  const validateOutboundTag = (tag?: string): string | null => {
    const clean = (tag || '').trim();
    if (!clean) return '请输入出站 Tag';
    if (clean === 'mcui-api') return 'Tag "mcui-api" 为系统保留标识';
    if (conflictTags.has(clean)) return `Tag "${clean}" 已存在，请更换其他名称`;
    return null;
  };

  const handleOk = async () => {
    if (activeTab === 'json') {
      try {
        const parsed = JSON.parse(jsonText) as XrayOutbound;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('出站 JSON 必须为对象');
        }
        const tagErr = validateOutboundTag(parsed.tag);
        if (tagErr) {
          message.error(tagErr);
          return;
        }
        if (!parsed.protocol?.trim()) {
          message.error('出站 JSON 必须包含 protocol 字段');
          return;
        }
        onSave({ ...parsed, tag: parsed.tag.trim(), protocol: parsed.protocol.trim() });
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'JSON 格式错误');
      }
      return;
    }

    const vals = await form.validateFields();
    const out = buildOutboundFromForm(vals, draftOutbound);
    onSave(out);
  };

  const hasFinalmask = Boolean((draftOutbound.streamSettings as Record<string, any> | undefined)?.finalmask);
  const supportsStream = STREAM_PROTOCOLS.has(protocol);

  return (
    <Modal
      open={open}
      title={mode === 'add' ? '添加出站 (Outbound)' : `编辑出站：${originalTag || ''}`}
      width={780}
      onCancel={onCancel}
      onOk={handleOk}
      okText="保存出站"
      cancelText="取消"
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 8,
            background: 'rgba(22, 119, 255, 0.05)',
            border: '1px solid rgba(22, 119, 255, 0.18)',
          }}
        >
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            <Space size={8} wrap>
              <LinkOutlined />
              <Text strong>通过分享链接解析 JSON / 表单配置</Text>
              <Tag color="blue">vless / vmess / trojan / ss / hy2 / wg / socks / http</Tag>
            </Space>
            <Space.Compact style={{ width: '100%' }}>
              <Input
                value={shareLinkInput}
                onChange={(e) => setShareLinkInput(e.target.value)}
                onPressEnter={handleParseShareLink}
                placeholder="粘贴节点分享链接，自动解析为表单与 JSON（支持 ECH / REALITY pqv / XHTTP / Hysteria2 finalmask）"
                allowClear
              />
              <Button type="primary" onClick={handleParseShareLink}>
                解析填充
              </Button>
            </Space.Compact>
          </Space>
        </div>

        <Tabs
          activeKey={activeTab}
          onChange={handleTabChange}
          items={[
            {
              key: 'form',
              label: '可视化表单',
              children: (
                <Form form={form} layout="vertical" size="middle">
                  {hasFinalmask && (
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginBottom: 12 }}
                      title="当前出站包含 finalmask 传输掩码配置，保存时会自动保留；如需修改请切换至 JSON 配置标签页。"
                    />
                  )}

                  <div className="mcui-form-grid-2">
                    <Form.Item
                      label="出站 Tag"
                      name="tag"
                      rules={[
                        {
                          validator: async (_, val) => {
                            const err = validateOutboundTag(val);
                            if (err) throw new Error(err);
                          },
                        },
                      ]}
                    >
                      <Input placeholder="例如 proxy-jp / direct / blocked" />
                    </Form.Item>

                    <Form.Item label="协议 (Protocol)" name="protocol" rules={[{ required: true }]}>
                      <Select
                        options={OUTBOUND_PROTOCOL_OPTIONS}
                        onChange={(nextProto: string) => {
                          if (nextProto === 'hysteria') {
                            form.setFieldsValue({ network: 'hysteria', security: 'tls', port: 443 });
                          } else if (form.getFieldValue('network') === 'hysteria') {
                            form.setFieldsValue({ network: 'tcp', security: 'none' });
                          }
                          if (nextProto === 'socks' && !form.getFieldValue('port')) {
                            form.setFieldValue('port', 1080);
                          }
                          if (nextProto === 'http' && !form.getFieldValue('port')) {
                            form.setFieldValue('port', 8080);
                          }
                          if (nextProto === 'wireguard' && !form.getFieldValue('wgPeers')?.length) {
                            form.setFieldValue('wgPeers', [
                              {
                                publicKey: '',
                                endpoint: '',
                                allowedIPs: ['0.0.0.0/0', '::/0'],
                                keepAlive: 25,
                              },
                            ]);
                          }
                        }}
                      />
                    </Form.Item>
                  </div>

                  <div className="mcui-form-grid-3">
                    <Form.Item
                      label="前置代理链 (dialerProxy)"
                      name="dialerProxy"
                      tooltip="填写另一个出站 Tag 实现多跳链式代理（落地 -> 中转）"
                    >
                      <AutoComplete
                        options={dialerOptions}
                        allowClear
                        placeholder="可选，如 relay-hk"
                      />
                    </Form.Item>

                    <Form.Item label="本地绑定 IP (sendThrough)" name="sendThrough">
                      <Input placeholder="可选，如 0.0.0.0 或多 IP 出口" />
                    </Form.Item>

                    <Form.Item label="目标解析策略 (targetStrategy)" name="targetStrategy">
                      <Select
                        allowClear
                        placeholder="默认 (跟随核心)"
                        options={OUTBOUND_DOMAIN_STRATEGIES.map((v) => ({ value: v, label: v }))}
                      />
                    </Form.Item>
                  </div>

                  {protocol === 'freedom' && (
                    <div className="mcui-form-section">
                      <div className="mcui-form-section-title">Freedom 直连设置</div>
                      <div className="mcui-form-grid-2">
                        <Form.Item label="域名解析策略 (domainStrategy)" name="freedomDomainStrategy">
                          <Select
                            options={OUTBOUND_DOMAIN_STRATEGIES.map((v) => ({ value: v, label: v }))}
                          />
                        </Form.Item>
                        <Form.Item label="重定向目标 (redirect)" name="freedomRedirect">
                          <Input placeholder="可选，例如 127.0.0.1:80" />
                        </Form.Item>
                        <Form.Item label="userLevel" name="freedomUserLevel">
                          <InputNumber min={0} style={{ width: '100%' }} placeholder="0" />
                        </Form.Item>
                        <Form.Item label="proxyProtocol 版本 (0/1/2)" name="freedomProxyProtocol">
                          <InputNumber min={0} max={2} style={{ width: '100%' }} placeholder="0" />
                        </Form.Item>
                      </div>

                      <Form.Item label="启用分片抗干扰 (Fragment)" name="freedomFragmentEnabled" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                      {freedomFragmentEnabled && (
                        <div className="mcui-form-grid-2">
                          <Form.Item label="Packets" name="freedomFragmentPackets">
                            <Input placeholder="tlshello / 1-3" />
                          </Form.Item>
                          <Form.Item label="Length" name="freedomFragmentLength">
                            <Input placeholder="10-20" />
                          </Form.Item>
                          <Form.Item label="Interval (ms)" name="freedomFragmentInterval">
                            <Input placeholder="10-20" />
                          </Form.Item>
                          <Form.Item label="maxSplit" name="freedomFragmentMaxSplit">
                            <Input placeholder="可选" />
                          </Form.Item>
                        </div>
                      )}

                      <Form.List name="freedomNoises">
                        {(fields, { add, remove }) => (
                          <div style={{ marginTop: 8 }}>
                            <Space style={{ marginBottom: 8 }}>
                              <Text strong>UDP 噪声注入 (Noises)</Text>
                              <Button
                                size="small"
                                icon={<PlusOutlined />}
                                onClick={() =>
                                  add({ type: 'rand', packet: '10-20', delay: '10-20', applyTo: 'ip' })
                                }
                              >
                                添加 Noise
                              </Button>
                            </Space>
                            {fields.map((field) => (
                              <Space key={field.key} align="baseline" wrap style={{ display: 'flex', marginBottom: 6 }}>
                                <Form.Item name={[field.name, 'type']} style={{ marginBottom: 0 }}>
                                  <Select
                                    style={{ width: 95 }}
                                    options={['rand', 'base64', 'str', 'hex'].map((v) => ({ value: v, label: v }))}
                                  />
                                </Form.Item>
                                <Form.Item name={[field.name, 'packet']} style={{ marginBottom: 0 }}>
                                  <Input placeholder="packet (如 10-20)" style={{ width: 130 }} />
                                </Form.Item>
                                <Form.Item name={[field.name, 'delay']} style={{ marginBottom: 0 }}>
                                  <Input placeholder="delay (如 10-20)" style={{ width: 120 }} />
                                </Form.Item>
                                <Form.Item name={[field.name, 'applyTo']} style={{ marginBottom: 0 }}>
                                  <Select
                                    style={{ width: 90 }}
                                    options={['ip', 'ipv4', 'ipv6'].map((v) => ({ value: v, label: v }))}
                                  />
                                </Form.Item>
                                <Button
                                  type="text"
                                  danger
                                  icon={<CloseCircleOutlined />}
                                  onClick={() => remove(field.name)}
                                />
                              </Space>
                            ))}
                          </div>
                        )}
                      </Form.List>
                    </div>
                  )}

                  {protocol === 'blackhole' && (
                    <div className="mcui-form-section">
                      <Form.Item label="拦截响应类型 (response.type)" name="blackholeResponseType">
                        <Select
                          options={[
                            { value: 'none', label: 'none (静默丢弃连接)' },
                            { value: 'http', label: 'http (返回 HTTP 403 Forbidden)' },
                          ]}
                        />
                      </Form.Item>
                    </div>
                  )}

                  {protocol === 'dns' && (
                    <div className="mcui-form-section">
                      <div className="mcui-form-section-title">DNS 出站设置</div>
                      <div className="mcui-form-grid-2">
                        <Form.Item label="覆盖网络 (network)" name="dnsNetwork">
                          <Select
                            allowClear
                            placeholder="默认 (保留原协议)"
                            options={[
                              { value: 'tcp', label: 'tcp' },
                              { value: 'udp', label: 'udp' },
                            ]}
                          />
                        </Form.Item>
                        <Form.Item label="覆盖目标服务器 (address)" name="dnsAddress">
                          <Input placeholder="可选，如 1.1.1.1" />
                        </Form.Item>
                        <Form.Item label="覆盖端口 (port)" name="dnsPort">
                          <InputNumber min={1} max={65535} style={{ width: '100%' }} placeholder="53" />
                        </Form.Item>
                        <Form.Item label="非 IP 查询策略 (nonIPQuery)" name="dnsNonIPQuery">
                          <Select
                            options={[
                              { value: 'drop', label: 'drop (丢弃)' },
                              { value: 'skip', label: 'skip (交给内置 DNS 处理)' },
                            ]}
                          />
                        </Form.Item>
                      </div>
                    </div>
                  )}

                  {protocol === 'loopback' && (
                    <div className="mcui-form-section">
                      <Form.Item
                        label="回环目标入站 Tag (inboundTag)"
                        name="loopbackInboundTag"
                        rules={[{ required: true, message: '请输入目标 inboundTag' }]}
                      >
                        <Input placeholder="例如 api-in 或指定入站 tag" />
                      </Form.Item>
                    </div>
                  )}

                  {protocol === 'wireguard' && (
                    <div className="mcui-form-section">
                      <div className="mcui-form-section-title">WireGuard / WARP 参数</div>
                      <Form.Item label="私钥 (secretKey)" name="wgSecretKey" rules={[{ required: true, message: '请输入 WireGuard 私钥' }]}>
                        <Input />
                      </Form.Item>
                      <div className="mcui-form-grid-2">
                        <Form.Item label="本端虚拟 IP (address, 逗号分隔)" name="wgAddress" rules={[{ required: true, message: '请输入至少一个 CIDR 地址' }]}>
                          <Input placeholder="172.16.0.2/32, 2606:4700:110::2/128" />
                        </Form.Item>
                        <Form.Item label="Reserved (逗号分隔整数)" name="wgReserved">
                          <Input placeholder="例如 12, 34, 56" />
                        </Form.Item>
                        <Form.Item label="MTU" name="wgMtu">
                          <InputNumber min={576} max={65535} style={{ width: '100%' }} />
                        </Form.Item>
                        <Form.Item label="domainStrategy" name="wgRemoteDNS">
                          <Select
                            allowClear
                            placeholder="默认"
                            options={OUTBOUND_DOMAIN_STRATEGIES.map((v) => ({ value: v, label: v }))}
                          />
                        </Form.Item>
                      </div>
                      <Form.Item label="禁用内核 TUN (noKernelTun)" name="wgNoKernelTun" valuePropName="checked">
                        <Switch />
                      </Form.Item>

                      <Form.List name="wgPeers">
                        {(fields, { add, remove }) => (
                          <div>
                            <Space style={{ marginBottom: 8 }}>
                              <Text strong>Peers 对端列表</Text>
                              <Button
                                size="small"
                                icon={<PlusOutlined />}
                                onClick={() =>
                                  add({
                                    publicKey: '',
                                    endpoint: '',
                                    allowedIPs: ['0.0.0.0/0', '::/0'],
                                    keepAlive: 25,
                                  })
                                }
                              >
                                添加 Peer
                              </Button>
                            </Space>
                            {fields.map((field) => (
                              <div
                                key={field.key}
                                style={{
                                  padding: 10,
                                  marginBottom: 8,
                                  border: '1px solid rgba(128,128,128,0.2)',
                                  borderRadius: 6,
                                }}
                              >
                                <div className="mcui-form-grid-2">
                                  <Form.Item
                                    label="对端公钥 (publicKey)"
                                    name={[field.name, 'publicKey']}
                                    rules={[{ required: true, message: '请输入对端公钥' }]}
                                  >
                                    <Input />
                                  </Form.Item>
                                  <Form.Item
                                    label="Endpoint (host:port)"
                                    name={[field.name, 'endpoint']}
                                    rules={[{ required: true, message: '请输入 endpoint' }]}
                                  >
                                    <Input placeholder="engage.cloudflareclient.com:2408" />
                                  </Form.Item>
                                  <Form.Item label="预共享密钥 (preSharedKey)" name={[field.name, 'preSharedKey']}>
                                    <Input />
                                  </Form.Item>
                                  <Form.Item label="KeepAlive (秒)" name={[field.name, 'keepAlive']}>
                                    <InputNumber min={0} style={{ width: '100%' }} />
                                  </Form.Item>
                                </div>
                                <Space align="start" style={{ width: '100%', justifyContent: 'space-between' }}>
                                  <Form.Item
                                    label="AllowedIPs"
                                    name={[field.name, 'allowedIPs']}
                                    style={{ flex: 1, minWidth: 320, marginBottom: 0 }}
                                  >
                                    <Select mode="tags" tokenSeparators={[',']} placeholder="0.0.0.0/0, ::/0" />
                                  </Form.Item>
                                  <Button
                                    danger
                                    size="small"
                                    style={{ marginTop: 30 }}
                                    onClick={() => remove(field.name)}
                                  >
                                    删除 Peer
                                  </Button>
                                </Space>
                              </div>
                            ))}
                          </div>
                        )}
                      </Form.List>
                    </div>
                  )}

                  {supportsStream && (
                    <>
                      <div className="mcui-form-section">
                        <div className="mcui-form-section-title">上游服务器凭据</div>
                        <div className="mcui-form-grid-2">
                          <Form.Item
                            label="服务器地址 (Address)"
                            name="address"
                            rules={[{ required: true, message: '请输入上游服务器地址' }]}
                          >
                            <Input placeholder="example.com 或 1.2.3.4" />
                          </Form.Item>
                          <Form.Item
                            label="端口 (Port)"
                            name="port"
                            rules={[{ required: true, message: '请输入端口' }]}
                          >
                            <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                          </Form.Item>
                        </div>

                        {(protocol === 'vless' || protocol === 'vmess') && (
                          <div className="mcui-form-grid-2">
                            <Form.Item label="UUID" required>
                              <Space.Compact style={{ width: '100%' }}>
                                <Form.Item
                                  name="uuid"
                                  noStyle
                                  rules={[{ required: true, message: '请输入 UUID' }]}
                                >
                                  <Input placeholder="标准 UUID 字符串" />
                                </Form.Item>
                                <Button
                                  icon={<ReloadOutlined />}
                                  onClick={() => form.setFieldValue('uuid', generateUUID())}
                                >
                                  随机
                                </Button>
                              </Space.Compact>
                            </Form.Item>

                            {protocol === 'vless' ? (
                              <Form.Item label="流控 (Flow)" name="flow">
                                <Select
                                  allowClear
                                  placeholder="无流控"
                                  options={[
                                    { value: 'xtls-rprx-vision', label: 'xtls-rprx-vision' },
                                    { value: 'xtls-rprx-vision-udp443', label: 'xtls-rprx-vision-udp443' },
                                  ]}
                                />
                              </Form.Item>
                            ) : (
                              <Form.Item label="加密方式 (Security)" name="vmessSecurity">
                                <Select
                                  options={['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'].map((v) => ({
                                    value: v,
                                    label: v,
                                  }))}
                                />
                              </Form.Item>
                            )}
                          </div>
                        )}

                        {protocol === 'vless' && (
                          <div className="mcui-form-grid-3">
                            <Form.Item label="VLESS Encryption" name="vlessEncryption">
                              <Input placeholder="none 或 mlkem768 字符串" />
                            </Form.Item>
                            <Form.Item label="Reverse Tag (可选)" name="vlessReverseTag">
                              <Input placeholder="反向代理 Tag" />
                            </Form.Item>
                            <Form.Item label="Preconnect (testpre)" name="vlessTestpre">
                              <InputNumber min={0} style={{ width: '100%' }} />
                            </Form.Item>
                          </div>
                        )}

                        {protocol === 'trojan' && (
                          <Form.Item
                            label="Trojan 密码"
                            name="password"
                            rules={[{ required: true, message: '请输入密码' }]}
                          >
                            <Input />
                          </Form.Item>
                        )}

                        {protocol === 'shadowsocks' && (
                          <div className="mcui-form-grid-2">
                            <Form.Item label="加密算法 (Method)" name="ssMethod" rules={[{ required: true }]}>
                              <Select options={SS_METHODS.map((v) => ({ value: v, label: v }))} />
                            </Form.Item>
                            <Form.Item
                              label="Shadowsocks 密码"
                              name="password"
                              rules={[{ required: true, message: '请输入密码' }]}
                            >
                              <Input />
                            </Form.Item>
                            <Form.Item label="启用 UDP over TCP (UoT)" name="ssUot" valuePropName="checked">
                              <Switch />
                            </Form.Item>
                            <Form.Item label="UoT Version" name="ssUotVersion">
                              <InputNumber min={1} max={2} style={{ width: '100%' }} placeholder="2" />
                            </Form.Item>
                          </div>
                        )}

                        {protocol === 'hysteria' && (
                          <div className="mcui-form-grid-2">
                            <Form.Item label="Hysteria2 认证密码 (auth)" name="hysteriaAuth">
                              <Input placeholder="Hysteria2 password" />
                            </Form.Item>
                            <Form.Item label="UDP Idle Timeout (秒)" name="hysteriaUdpIdleTimeout">
                              <InputNumber min={4} max={600} style={{ width: '100%' }} />
                            </Form.Item>
                          </div>
                        )}

                        {(protocol === 'socks' || protocol === 'http') && (
                          <>
                            <div className="mcui-form-grid-2">
                              <Form.Item label="用户名 (可选)" name="username">
                                <Input />
                              </Form.Item>
                              <Form.Item label="密码 (可选)" name="password">
                                <Input />
                              </Form.Item>
                            </div>
                            {protocol === 'http' && (
                              <Form.Item label="自定义 HTTP Headers (JSON 对象，可选)" name="httpHeadersJson">
                                <Input.TextArea rows={2} placeholder='{"User-Agent": "Mozilla/5.0"}' />
                              </Form.Item>
                            )}
                          </>
                        )}
                      </div>

                      <div className="mcui-form-section">
                        <div className="mcui-form-section-title">传输层 (Transport)</div>
                        <div className="mcui-form-grid-2">
                          <Form.Item label="传输协议 (Network)" name="network">
                            <Select
                              disabled={protocol === 'hysteria'}
                              options={
                                protocol === 'hysteria'
                                  ? [{ value: 'hysteria', label: 'hysteria' }]
                                  : [
                                      { value: 'tcp', label: 'TCP (raw)' },
                                      { value: 'ws', label: 'WebSocket (ws)' },
                                      { value: 'grpc', label: 'gRPC' },
                                      { value: 'httpupgrade', label: 'HTTPUpgrade' },
                                      { value: 'xhttp', label: 'XHTTP (SplitHTTP)' },
                                      { value: 'kcp', label: 'mKCP' },
                                    ]
                              }
                            />
                          </Form.Item>
                          <Form.Item label="传输安全 (Security)" name="security">
                            <Select
                              options={
                                protocol === 'hysteria'
                                  ? [
                                      { value: 'tls', label: 'TLS' },
                                      { value: 'none', label: 'none' },
                                    ]
                                  : [
                                      { value: 'none', label: 'none (无加密)' },
                                      { value: 'tls', label: 'TLS' },
                                      { value: 'reality', label: 'REALITY' },
                                    ]
                              }
                            />
                          </Form.Item>
                        </div>

                        {network === 'tcp' && (
                          <div className="mcui-form-grid-3">
                            <Form.Item label="TCP 伪装类型" name="tcpHeaderType">
                              <Select
                                options={[
                                  { value: 'none', label: 'none (不伪装)' },
                                  { value: 'http', label: 'http' },
                                ]}
                              />
                            </Form.Item>
                            {tcpHeaderType === 'http' && (
                              <>
                                <Form.Item label="HTTP Path (逗号分隔)" name="tcpHttpPath">
                                  <Input placeholder="/" />
                                </Form.Item>
                                <Form.Item label="HTTP Host (逗号分隔)" name="tcpHttpHost">
                                  <Input placeholder="example.com" />
                                </Form.Item>
                              </>
                            )}
                          </div>
                        )}

                        {network === 'kcp' && (
                          <div className="mcui-form-grid-3">
                            <Form.Item label="MTU" name="kcpMtu">
                              <InputNumber min={576} max={1460} style={{ width: '100%' }} />
                            </Form.Item>
                            <Form.Item label="TTI" name="kcpTti">
                              <InputNumber min={10} max={100} style={{ width: '100%' }} />
                            </Form.Item>
                            <Form.Item label="拥塞控制" name="kcpCongestion" valuePropName="checked">
                              <Switch />
                            </Form.Item>
                            <Form.Item label="上行容量 (MB/s)" name="kcpUplinkCapacity">
                              <InputNumber min={0} style={{ width: '100%' }} />
                            </Form.Item>
                            <Form.Item label="下行容量 (MB/s)" name="kcpDownlinkCapacity">
                              <InputNumber min={0} style={{ width: '100%' }} />
                            </Form.Item>
                          </div>
                        )}

                        {network === 'ws' && (
                          <div className="mcui-form-grid-2">
                            <Form.Item label="WebSocket Path" name="wsPath">
                              <Input placeholder="/" />
                            </Form.Item>
                            <Form.Item label="WebSocket Host" name="wsHost">
                              <Input placeholder="cdn.example.com" />
                            </Form.Item>
                          </div>
                        )}

                        {network === 'grpc' && (
                          <div className="mcui-form-grid-3">
                            <Form.Item label="Service Name" name="grpcServiceName">
                              <Input placeholder="grpc" />
                            </Form.Item>
                            <Form.Item label="Authority" name="grpcAuthority">
                              <Input placeholder="可选" />
                            </Form.Item>
                            <Form.Item label="MultiMode" name="grpcMultiMode" valuePropName="checked">
                              <Switch />
                            </Form.Item>
                          </div>
                        )}

                        {network === 'httpupgrade' && (
                          <div className="mcui-form-grid-2">
                            <Form.Item label="Path" name="httpupgradePath">
                              <Input placeholder="/" />
                            </Form.Item>
                            <Form.Item label="Host" name="httpupgradeHost">
                              <Input placeholder="example.com" />
                            </Form.Item>
                          </div>
                        )}

                        {network === 'xhttp' && (
                          <>
                            <div className="mcui-form-grid-3">
                              <Form.Item label="Path" name="xhttpPath">
                                <Input placeholder="/" />
                              </Form.Item>
                              <Form.Item label="Host" name="xhttpHost">
                                <Input placeholder="example.com" />
                              </Form.Item>
                              <Form.Item label="Mode" name="xhttpMode">
                                <Select
                                  options={['auto', 'packet-up', 'stream-up', 'stream-one'].map((v) => ({
                                    value: v,
                                    label: v,
                                  }))}
                                />
                              </Form.Item>
                            </div>
                            <Form.Item label="XHTTP 扩展参数 (Extra JSON，可选)" name="xhttpExtraJson">
                              <Input.TextArea rows={2} placeholder='{"scMaxEachPostBytes": 1000000}' />
                            </Form.Item>
                          </>
                        )}

                        {security === 'tls' && (
                          <div style={{ marginTop: 8 }}>
                            <div className="mcui-form-section-title">TLS 参数</div>
                            <div className="mcui-form-grid-3">
                              <Form.Item label="SNI (serverName)" name="tlsServerName">
                                <Input placeholder="example.com" />
                              </Form.Item>
                              <Form.Item label="uTLS 指纹" name="tlsFingerprint">
                                <Select
                                  allowClear
                                  placeholder="默认"
                                  options={UTLS_FINGERPRINTS.map((v) => ({ value: v, label: v }))}
                                />
                              </Form.Item>
                              <Form.Item label="ALPN" name="tlsAlpn">
                                <Select
                                  mode="tags"
                                  options={['h3', 'h2', 'http/1.1'].map((v) => ({ value: v, label: v }))}
                                />
                              </Form.Item>
                              <Form.Item label="ECH Config List" name="tlsEchConfigList">
                                <Input placeholder="可选 Base64 / DNS 记录" />
                              </Form.Item>
                              <Form.Item label="校验证书域名 (verifyPeerCertByName)" name="tlsVerifyPeerCertByName">
                                <Input placeholder="可选" />
                              </Form.Item>
                              <Form.Item label="Pinned Cert SHA256" name="tlsPinnedPeerCertSha256">
                                <Input placeholder="可选指纹" />
                              </Form.Item>
                            </div>
                            <Form.Item label="跳过证书验证 (allowInsecure)" name="tlsAllowInsecure" valuePropName="checked">
                              <Switch />
                            </Form.Item>
                          </div>
                        )}

                        {security === 'reality' && (
                          <div style={{ marginTop: 8 }}>
                            <div className="mcui-form-section-title">REALITY 参数</div>
                            <div className="mcui-form-grid-3">
                              <Form.Item label="SNI (serverName)" name="realityServerName">
                                <Input placeholder="www.microsoft.com" />
                              </Form.Item>
                              <Form.Item label="uTLS 指纹" name="realityFingerprint">
                                <Select options={UTLS_FINGERPRINTS.map((v) => ({ value: v, label: v }))} />
                              </Form.Item>
                              <Form.Item label="Public Key (pbk)" name="realityPublicKey">
                                <Input placeholder="REALITY 公钥" />
                              </Form.Item>
                              <Form.Item label="Short ID (sid)" name="realityShortId">
                                <Input placeholder="01234567" />
                              </Form.Item>
                              <Form.Item label="SpiderX (spx)" name="realitySpiderX">
                                <Input placeholder="/" />
                              </Form.Item>
                              <Form.Item label="MLDSA65 Verify (pqv)" name="realityMldsa65Verify">
                                <Input placeholder="可选抗量子公钥" />
                              </Form.Item>
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  <Collapse
                    size="small"
                    items={[
                      {
                        key: 'sockopt',
                        label: 'Sockopt 高级网络选项（TcpFastOpen / MPTCP / HappyEyeballs / 策略路由）',
                        children: (
                          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                            <Form.Item label="启用 Sockopt 自定义参数" name="sockoptEnabled" valuePropName="checked">
                              <Switch />
                            </Form.Item>
                            {sockoptEnabled && (
                              <>
                                <div className="mcui-form-grid-3">
                                  <Form.Item label="sockopt.domainStrategy" name="sockoptDomainStrategy">
                                    <Select
                                      allowClear
                                      options={OUTBOUND_DOMAIN_STRATEGIES.map((v) => ({ value: v, label: v }))}
                                    />
                                  </Form.Item>
                                  <Form.Item label="addressPortStrategy" name="sockoptAddressPortStrategy">
                                    <Select
                                      allowClear
                                      options={ADDRESS_PORT_STRATEGY_OPTIONS.map((v) => ({ value: v, label: v }))}
                                    />
                                  </Form.Item>
                                  <Form.Item label="TCP Congestion" name="sockoptTcpCongestion">
                                    <Select
                                      allowClear
                                      options={TCP_CONGESTION_OPTIONS.map((v) => ({ value: v, label: v }))}
                                    />
                                  </Form.Item>
                                  <Form.Item label="绑定网卡 (interface)" name="sockoptInterface">
                                    <Input placeholder="如 eth0 / wg0" />
                                  </Form.Item>
                                  <Form.Item label="SO_MARK" name="sockoptMark">
                                    <InputNumber min={0} style={{ width: '100%' }} />
                                  </Form.Item>
                                  <Form.Item label="TProxy" name="sockoptTproxy">
                                    <Select
                                      allowClear
                                      options={['off', 'redirect', 'tproxy'].map((v) => ({ value: v, label: v }))}
                                    />
                                  </Form.Item>
                                </div>
                                <Space wrap size="large">
                                  <Form.Item label="TCP Fast Open" name="sockoptTcpFastOpen" valuePropName="checked">
                                    <Switch />
                                  </Form.Item>
                                  <Form.Item label="TCP MPTCP" name="sockoptTcpMptcp" valuePropName="checked">
                                    <Switch />
                                  </Form.Item>
                                  <Form.Item label="Penetrate" name="sockoptPenetrate" valuePropName="checked">
                                    <Switch />
                                  </Form.Item>
                                  <Form.Item label="HappyEyeballs" name="sockoptHappyEyeballsEnabled" valuePropName="checked">
                                    <Switch />
                                  </Form.Item>
                                </Space>
                                {sockoptHappyEyeballsEnabled && (
                                  <div className="mcui-form-grid-3">
                                    <Form.Item label="tryDelayMs" name="sockoptHeTryDelayMs">
                                      <InputNumber min={0} style={{ width: '100%' }} />
                                    </Form.Item>
                                    <Form.Item label="interleave" name="sockoptHeInterleave">
                                      <InputNumber min={1} style={{ width: '100%' }} />
                                    </Form.Item>
                                    <Form.Item label="maxConcurrentTry" name="sockoptHeMaxConcurrentTry">
                                      <InputNumber min={1} style={{ width: '100%' }} />
                                    </Form.Item>
                                    <Form.Item label="prioritizeIPv6" name="sockoptHePrioritizeIPv6" valuePropName="checked">
                                      <Switch />
                                    </Form.Item>
                                  </div>
                                )}
                              </>
                            )}
                          </Space>
                        ),
                      },
                      {
                        key: 'mux',
                        label: 'Mux 多路复用与 XUDP 设置',
                        children: (
                          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                            <Form.Item label="启用 Mux" name="muxEnabled" valuePropName="checked">
                              <Switch />
                            </Form.Item>
                            {muxEnabled && (
                              <div className="mcui-form-grid-3">
                                <Form.Item label="concurrency" name="muxConcurrency">
                                  <InputNumber min={-1} max={1024} style={{ width: '100%' }} />
                                </Form.Item>
                                <Form.Item label="xudpConcurrency" name="muxXudpConcurrency">
                                  <InputNumber min={-1} max={1024} style={{ width: '100%' }} />
                                </Form.Item>
                                <Form.Item label="xudpProxyUDP443" name="muxXudpProxyUDP443">
                                  <Select
                                    options={['reject', 'allow', 'skip'].map((v) => ({ value: v, label: v }))}
                                  />
                                </Form.Item>
                              </div>
                            )}
                          </Space>
                        ),
                      },
                    ]}
                  />
                </Form>
              ),
            },
            {
              key: 'json',
              label: 'JSON 配置',
              children: (
                <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                  <Space wrap>
                    <Button size="small" onClick={handleFormatJson}>
                      格式化 JSON
                    </Button>
                    <Button size="small" icon={<SyncOutlined />} onClick={handleApplyJsonToForm}>
                      同步回表单
                    </Button>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => copyToClipboard(jsonText).then(() => message.success('已复制出站 JSON'))}
                    >
                      复制 JSON
                    </Button>
                  </Space>
                  <Input.TextArea
                    rows={18}
                    value={jsonText}
                    onChange={(e) => setJsonText(e.target.value)}
                    style={{ fontFamily: 'monospace', fontSize: 12 }}
                  />
                </Space>
              ),
            },
          ]}
        />
      </Space>
    </Modal>
  );
}
