import { useState } from 'react';
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Table, message } from 'antd';

type Item = Record<string, any>;
interface Props {
  outbounds: string;
  setOutbounds: (value: string) => void;
  route: string;
  setRoute: (value: string) => void;
  endpoints: string;
  ruleSet: string;
}

export default function SingboxVisual({ outbounds, setOutbounds, route, setRoute, endpoints, ruleSet }: Props) {
  const [editing, setEditing] = useState<{ kind: 'outbound' | 'rule'; index: number } | null>(null);
  const [form] = Form.useForm();
  let items: Item[], config: Item, endpointItems: Item[], sets: Item[];
  try {
    items = JSON.parse(outbounds); config = JSON.parse(route); endpointItems = JSON.parse(endpoints); sets = JSON.parse(ruleSet);
    if (!Array.isArray(items) || !Array.isArray(endpointItems) || !Array.isArray(sets) || !config || Array.isArray(config) || typeof config !== 'object' || (config.rules && !Array.isArray(config.rules))) throw new Error();
  } catch {
    return <Alert type="error" showIcon title="配置格式有误，请先在高级 JSON 中修正" />;
  }
  const rules: Item[] = config.rules || [];
  const targets = [...items, ...endpointItems].map((item) => item.tag).filter((tag): tag is string => typeof tag === 'string');
  const references = (tag: string) => {
    const found: string[] = [];
    if (config.final === tag) found.push('默认出站');
    const visit = (value: any, path: string) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, entry] of Object.entries(value)) {
        if ((key === 'outbound' || key === 'detour' || key === 'download_detour') && entry === tag) found.push(path);
        if (key === 'outbounds' && Array.isArray(entry) && entry.includes(tag)) found.push(path);
        if (typeof entry === 'object') visit(entry, path);
      }
    };
    rules.forEach((rule, i) => visit(rule, `规则 ${i + 1}`));
    items.forEach((item, i) => { if (item.tag !== tag) visit(item, `出站 ${item.tag || i + 1}`); });
    endpointItems.forEach((item, i) => visit(item, `端点 ${item.tag || i + 1}`));
    sets.forEach((item, i) => visit(item, `规则集 ${item.tag || i + 1}`));
    return [...new Set(found)];
  };
  const open = (kind: 'outbound' | 'rule', index: number) => {
    const item = index < 0 ? {} : (kind === 'outbound' ? items[index] : rules[index]);
    form.resetFields();
    form.setFieldsValue({ ...item, rule_set: typeof item.rule_set === 'string' ? [item.rule_set] : item.rule_set, protocol: typeof item.protocol === 'string' ? [item.protocol] : item.protocol, domain: Array.isArray(item.domain) ? item.domain.join('\n') : item.domain, ip_cidr: Array.isArray(item.ip_cidr) ? item.ip_cidr.join('\n') : item.ip_cidr });
    setEditing({ kind, index });
  };
  const save = async () => {
    const values = await form.validateFields();
    if (!editing) return;
    if (editing.kind === 'outbound') {
      const old = editing.index < 0 ? {} : items[editing.index];
      if (targets.includes(values.tag) && values.tag !== old.tag) { message.error('标签已存在'); return; }
      if (old.tag && old.tag !== values.tag && references(old.tag).length) {
        message.warning(`请先解除或修改引用：${references(old.tag).join('、')}`); return;
      }
      const next = { ...old, ...values };
      const copy = [...items];
      if (editing.index < 0) copy.push(next); else copy[editing.index] = next;
      setOutbounds(JSON.stringify(copy, null, 2));
    } else {
      const old = editing.index < 0 ? {} : rules[editing.index];
      const next = { ...old, ...values };
      for (const field of ['domain', 'ip_cidr']) {
        if (typeof values[field] === 'string') {
          const list = values[field].split(/\n|,/).map((value: string) => value.trim()).filter(Boolean);
          if (list.length) next[field] = list; else delete next[field];
        }
      }
      if (next.action !== 'route') delete next.outbound;
      const copy = [...rules];
      if (editing.index < 0) copy.push(next); else copy[editing.index] = next;
      setRoute(JSON.stringify({ ...config, rules: copy }, null, 2));
    }
    setEditing(null);
  };
  const move = (index: number, delta: number) => {
    const copy = [...rules]; const [item] = copy.splice(index, 1); copy.splice(index + delta, 0, item);
    setRoute(JSON.stringify({ ...config, rules: copy }, null, 2));
  };
  return <Space orientation="vertical" size={16} style={{ width: '100%' }}>
    <Card title="出站管理" extra={<Button onClick={() => open('outbound', -1)}>添加出站</Button>}>
      <Table pagination={false} rowKey={(_, i) => String(i)} dataSource={items} columns={[
        { title: '标签', dataIndex: 'tag' }, { title: '类型', dataIndex: 'type' },
        { title: '操作', render: (_, item, index) => <Space><Button onClick={() => open('outbound', index)}>编辑</Button><Button danger onClick={() => {
          const refs = references(item.tag); if (refs.length) { message.warning(`请先处理引用：${refs.join('、')}`); return; }
          if (index === 0 && !config.final && !window.confirm(`默认出站将变为 ${items[1]?.tag || '无'}，确认删除？`)) return;
          if (window.confirm(`确认删除出站 ${item.tag}？`)) setOutbounds(JSON.stringify(items.filter((_, i) => i !== index), null, 2));
        }}>删除</Button></Space> },
      ]} />
    </Card>
    <Card title="路由规则" extra={<Button onClick={() => open('rule', -1)}>添加规则</Button>}>
      <Space style={{ marginBottom: 16 }}>默认出站<Select allowClear style={{ minWidth: 180 }} value={config.final} options={targets.map((tag) => ({ value: tag }))} onChange={(value) => { const next = { ...config }; if (value) next.final = value; else delete next.final; setRoute(JSON.stringify(next, null, 2)); }} /></Space>
      <Table pagination={false} rowKey={(_, i) => String(i)} dataSource={rules} columns={[
        { title: '匹配条件', render: (_, item) => Object.keys(item).filter((key) => !['action', 'outbound'].includes(key)).join('、') || '全部' },
        { title: '动作', dataIndex: 'action', render: (value) => value || 'route' }, { title: '目标', dataIndex: 'outbound' },
        { title: '操作', render: (_, _item, index) => <Space wrap><Button disabled={index === 0} onClick={() => move(index, -1)}>上移</Button><Button disabled={index === rules.length - 1} onClick={() => move(index, 1)}>下移</Button><Button onClick={() => open('rule', index)}>编辑</Button><Button danger onClick={() => { if (window.confirm('确认删除规则？')) setRoute(JSON.stringify({ ...config, rules: rules.filter((_, i) => i !== index) }, null, 2)); }}>删除</Button></Space> },
      ]} />
    </Card>
    <Modal open={!!editing} title={editing?.kind === 'outbound' ? '编辑出站' : '编辑路由规则'} onCancel={() => setEditing(null)} onOk={() => void save()} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={{ action: 'route' }}>
        {editing?.kind === 'outbound' ? <>
          <Form.Item name="tag" label="标签" rules={[{ required: true, whitespace: true }]}><Input /></Form.Item>
          <Form.Item name="type" label="类型" rules={[{ required: true }]}><Select options={['direct', 'socks', 'http', 'shadowsocks', 'vless', 'vmess', 'trojan', 'hysteria2', 'tuic', 'anytls'].map((value) => ({ value }))} /></Form.Item>
          <Form.Item name="server" label="服务器"><Input /></Form.Item>
          <Form.Item name="server_port" label="端口"><InputNumber min={1} max={65535} /></Form.Item>
          <Form.Item name="uuid" label="UUID"><Input /></Form.Item>
          <Form.Item name="password" label="密码"><Input.Password /></Form.Item>
          <Form.Item name="method" label="加密方式"><Input /></Form.Item>
          <Form.Item name="username" label="用户名"><Input /></Form.Item>
          <Form.Item name="detour" label="上游出站"><Select allowClear options={targets.map((value) => ({ value }))} /></Form.Item>
        </> : <>
          <Form.Item name="domain" label="域名（每行一个）"><Input.TextArea /></Form.Item>
          <Form.Item name="ip_cidr" label="目标 IP / CIDR（每行一个）"><Input.TextArea /></Form.Item>
          <Form.Item name="protocol" label="协议"><Select mode="tags" options={['http', 'tls', 'quic', 'dns', 'bittorrent'].map((value) => ({ value }))} /></Form.Item>
          <Form.Item name="rule_set" label="规则集"><Select mode="multiple" options={sets.map((set) => ({ value: set.tag }))} /></Form.Item>
          <Form.Item name="action" label="动作"><Select options={['route', 'reject', 'sniff', 'hijack-dns', 'resolve'].map((value) => ({ value }))} /></Form.Item>
          <Form.Item noStyle shouldUpdate>{({ getFieldValue }) => getFieldValue('action') === 'route' && <Form.Item name="outbound" label="目标出站"><Select options={targets.map((value) => ({ value }))} /></Form.Item>}</Form.Item>
        </>}
      </Form>
    </Modal>
  </Space>;
}
