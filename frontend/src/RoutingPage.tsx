import { Card, Select, Space, Typography } from 'antd';
import { useSearchParams } from 'react-router-dom';
import XrayRoutingPage from './XrayRoutingPage';
import SingboxRoutingPage from './SingboxRoutingPage';

// Add Core editors here when their routing or outbound configuration is supported.
const editors = {
  xray: { label: 'Xray', component: XrayRoutingPage },
  'sing-box': { label: 'sing-box', component: SingboxRoutingPage },
};

export default function RoutingPage() {
  const [params, setParams] = useSearchParams();
  const core = params.get('core') === 'sing-box' ? 'sing-box' : 'xray';
  const Editor = editors[core].component;
  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap>
          <Typography.Text>代理内核</Typography.Text>
          <Select value={core} style={{ minWidth: 180 }} options={Object.entries(editors).map(([value, editor]) => ({ value, label: editor.label }))}
            onChange={(value) => {
              if (!window.confirm('切换内核会关闭当前编辑页面，请确认已保存需要保留的修改。')) return;
              const next = new URLSearchParams(params);
              next.set('core', value);
              setParams(next);
            }} />
        </Space>
      </Card>
      <Editor key={core} />
    </Space>
  );
}
