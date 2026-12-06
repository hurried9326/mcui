import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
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
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import {
  findTagReferences,
  getAllTargetTags,
  isGroupOutbound,
  propagateTagRename,
} from './templateHelpers';
import type { SingboxOutbound, SingboxTemplateState } from './types';

const { Text } = Typography;

export interface SingboxGroupsSectionProps {
  template: SingboxTemplateState;
  mutateTemplate: (mutator: (draft: SingboxTemplateState) => void) => void;
}

interface GroupFormValues {
  tag: string;
  type: 'urltest' | 'selector';
  outbounds: string[];
  default?: string;
  url?: string;
  interval?: string;
  tolerance?: number;
  idle_timeout?: string;
}

export default function SingboxGroupsSection({
  template,
  mutateTemplate,
}: SingboxGroupsSectionProps) {
  const { tx } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [form] = Form.useForm<GroupFormValues>();

  const groupType = Form.useWatch('type', form) || 'urltest';
  const selectedMembers = Form.useWatch('outbounds', form) || [];

  const groupRows = useMemo(
    () =>
      template.outbounds
        .map((ob, idx) => ({ ...ob, __idx: idx }))
        .filter((ob) => isGroupOutbound(ob)),
    [template.outbounds],
  );

  const memberOptions = useMemo(() => {
    const editingTag = editingIdx !== null ? template.outbounds[editingIdx]?.tag : undefined;
    return getAllTargetTags(template)
      .filter((t) => t !== editingTag)
      .map((t) => ({ value: t, label: t }));
  }, [template, editingIdx]);

  useEffect(() => {
    if (!modalOpen) return;
    const ob = editingIdx !== null ? template.outbounds[editingIdx] : null;
    form.resetFields();
    if (!ob) {
      form.setFieldsValue({
        tag: `auto-${groupRows.length + 1}`,
        type: 'urltest',
        outbounds: [],
        url: 'https://www.gstatic.com/generate_204',
        interval: '3m',
        tolerance: 50,
      });
      return;
    }
    form.setFieldsValue({
      tag: ob.tag,
      type: ob.type === 'selector' ? 'selector' : 'urltest',
      outbounds: Array.isArray(ob.outbounds) ? ob.outbounds : [],
      default: ob.default,
      url: ob.url || 'https://www.gstatic.com/generate_204',
      interval: ob.interval || '3m',
      tolerance: typeof ob.tolerance === 'number' ? ob.tolerance : 50,
      idle_timeout: ob.idle_timeout,
    });
  }, [modalOpen, editingIdx, template.outbounds, groupRows.length, form]);

  const handleSave = async () => {
    const vals = await form.validateFields();
    const tag = vals.tag.trim();
    const originalTag = editingIdx !== null ? template.outbounds[editingIdx]?.tag : undefined;
    const allTags = getAllTargetTags(template);
    if (tag !== originalTag && allTags.includes(tag)) {
      message.error(tx(`标签 "${tag}" 已存在`, `Tag "${tag}" already exists`));
      return;
    }
    const next: SingboxOutbound =
      vals.type === 'urltest'
        ? {
            type: 'urltest',
            tag,
            outbounds: vals.outbounds,
            ...(vals.url?.trim() ? { url: vals.url.trim() } : {}),
            ...(vals.interval?.trim() ? { interval: vals.interval.trim() } : {}),
            ...(typeof vals.tolerance === 'number' ? { tolerance: vals.tolerance } : {}),
            ...(vals.idle_timeout?.trim() ? { idle_timeout: vals.idle_timeout.trim() } : {}),
          }
        : {
            type: 'selector',
            tag,
            outbounds: vals.outbounds,
            ...(vals.default ? { default: vals.default } : {}),
          };

    mutateTemplate((draft) => {
      if (editingIdx === null) {
        draft.outbounds.push(next);
      } else {
        draft.outbounds[editingIdx] = next;
        if (originalTag && originalTag !== tag) {
          propagateTagRename(draft, originalTag, tag);
        }
      }
    });
    setModalOpen(false);
    message.success(
      editingIdx === null
        ? tx(`已添加出站组 ${tag}`, `Added outbound group ${tag}`)
        : tx(`已更新出站组 ${tag}`, `Updated outbound group ${tag}`),
    );
  };

  const columns: ColumnsType<SingboxOutbound & { __idx: number }> = [
    {
      title: tx('标签 (tag)', 'Tag'),
      dataIndex: 'tag',
      width: 180,
      render: (tag) => <Text strong className="mono">{tag}</Text>,
    },
    {
      title: tx('组类型', 'Group Type'),
      width: 150,
      render: (_, row) => (
        <Tag color={row.type === 'urltest' ? 'blue' : 'cyan'}>
          {row.type === 'urltest' ? tx('urltest (自动测速)', 'urltest (Auto)') : tx('selector (手动策略)', 'selector (Manual)')}
        </Tag>
      ),
    },
    {
      title: tx('成员出站', 'Members'),
      render: (_, row) => (
        <Space size={4} wrap>
          {(row.outbounds || []).map((m) => (
            <Tag key={m} className="mono">{m}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: tx('测速 / 默认参数', 'Probe / Default Params'),
      width: 240,
      render: (_, row) =>
        row.type === 'urltest' ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {row.interval || '3m'} · {tx('容差', 'Tolerance')} {row.tolerance ?? 50}ms
          </Text>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {tx('默认:', 'Default:')} {row.default || row.outbounds?.[0] || '-'}
          </Text>
        ),
    },
    {
      title: tx('操作', 'Actions'),
      width: 120,
      render: (_, row) => {
        const refs = findTagReferences(template, row.tag, tx);
        return (
          <Space size={4}>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={() => {
                setEditingIdx(row.__idx);
                setModalOpen(true);
              }}
            >
              {tx('编辑', 'Edit')}
            </Button>
            <Popconfirm
              title={tx(`确认删除出站组 "${row.tag}"？`, `Delete outbound group "${row.tag}"?`)}
              description={refs.length ? tx(`请先解除引用：${refs.join('、')}`, `Please remove references first: ${refs.join(', ')}`) : undefined}
              okButtonProps={{ disabled: refs.length > 0 }}
              onConfirm={() =>
                mutateTemplate((draft) => {
                  draft.outbounds.splice(row.__idx, 1);
                })
              }
            >
              <Button type="link" size="small" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        title={tx(
          'sing-box 使用 urltest（自动延迟测速选优）和 selector（策略组）出站类型实现负载均衡与故障转移。创建后可在路由规则或默认出站中直接引用。',
          'sing-box uses urltest (automatic latency selection) and selector (policy group) outbound types for load balancing and failover. Once created, they can be referenced directly in routing rules or default outbound.',
        )}
      />

      <Space>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditingIdx(null);
            setModalOpen(true);
          }}
        >
          {tx('新建出站组', 'New Outbound Group')}
        </Button>
      </Space>

      <Table
        rowKey="__idx"
        size="small"
        scroll={{ x: 720 }}
        pagination={false}
        columns={columns}
        dataSource={groupRows}
        locale={{ emptyText: <Empty description={tx('暂无 urltest / selector 出站组', 'No urltest / selector outbound groups')} /> }}
      />

      <Modal
        open={modalOpen}
        title={
          editingIdx === null
            ? tx('新建出站组', 'New Outbound Group')
            : tx(`编辑出站组: ${template.outbounds[editingIdx]?.tag || ''}`, `Edit Outbound Group: ${template.outbounds[editingIdx]?.tag || ''}`)
        }
        width={620}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSave()}
        okText={tx('保存出站组', 'Save Group')}
        cancelText={tx('取消', 'Cancel')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" size="small">
          <div className="mcui-form-grid-2">
            <Form.Item name="tag" label={tx('组标签 (tag)', 'Group Tag (tag)')} rules={[{ required: true, whitespace: true }]}>
              <Input placeholder={tx('例如 auto-proxy', 'e.g. auto-proxy')} />
            </Form.Item>
            <Form.Item name="type" label={tx('组类型', 'Group Type')} rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'urltest', label: tx('urltest (自动测速选优)', 'urltest (Auto Latency Select)') },
                  { value: 'selector', label: tx('selector (手动策略组)', 'selector (Manual Selector)') },
                ]}
              />
            </Form.Item>
          </div>

          <Form.Item
            name="outbounds"
            label={tx('包含成员出站 (outbounds)', 'Member Outbounds (outbounds)')}
            rules={[{ required: true, message: tx('请至少选择一个成员出站', 'Please select at least one member outbound') }]}
          >
            <Select mode="multiple" placeholder={tx('选择成员出站标签', 'Select member outbound tags')} options={memberOptions} />
          </Form.Item>

          {groupType === 'urltest' ? (
            <>
              <Form.Item name="url" label={tx('测速 URL', 'Probe URL')}>
                <Input placeholder="https://www.gstatic.com/generate_204" />
              </Form.Item>
              <div className="mcui-form-grid-2">
                <Form.Item name="interval" label={tx('测速间隔 (interval)', 'Probe Interval (interval)')}>
                  <Input placeholder="3m" />
                </Form.Item>
                <Form.Item name="tolerance" label={tx('延迟容差 (tolerance, ms)', 'Tolerance (tolerance, ms)')}>
                  <InputNumber min={0} max={5000} style={{ width: '100%' }} />
                </Form.Item>
              </div>
              <Form.Item name="idle_timeout" label={tx('空闲超时 (idle_timeout，可选)', 'Idle Timeout (idle_timeout, optional)')}>
                <Input placeholder="30m" />
              </Form.Item>
            </>
          ) : (
            <Form.Item name="default" label={tx('默认选中出站 (default，可选)', 'Default Outbound (default, optional)')}>
              <Select
                allowClear
                placeholder={tx('留空默认选择第一个成员', 'Leave blank to use first member')}
                options={selectedMembers.map((m) => ({ value: m, label: m }))}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </Space>
  );
}
