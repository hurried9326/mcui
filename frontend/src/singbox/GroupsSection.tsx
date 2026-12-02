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
      message.error(`标签 "${tag}" 已存在`);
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
    message.success(editingIdx === null ? `已添加出站组 ${tag}` : `已更新出站组 ${tag}`);
  };

  const columns: ColumnsType<SingboxOutbound & { __idx: number }> = [
    {
      title: '标签 (tag)',
      dataIndex: 'tag',
      width: 180,
      render: (tag) => <Text strong className="mono">{tag}</Text>,
    },
    {
      title: '组类型',
      width: 150,
      render: (_, row) => (
        <Tag color={row.type === 'urltest' ? 'blue' : 'cyan'}>
          {row.type === 'urltest' ? 'urltest (自动测速)' : 'selector (手动策略)'}
        </Tag>
      ),
    },
    {
      title: '成员出站',
      render: (_, row) => (
        <Space size={4} wrap>
          {(row.outbounds || []).map((m) => (
            <Tag key={m} className="mono">{m}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: '测速 / 默认参数',
      width: 240,
      render: (_, row) =>
        row.type === 'urltest' ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {row.interval || '3m'} · 容差 {row.tolerance ?? 50}ms
          </Text>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            默认: {row.default || row.outbounds?.[0] || '-'}
          </Text>
        ),
    },
    {
      title: '操作',
      width: 120,
      render: (_, row) => {
        const refs = findTagReferences(template, row.tag);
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
              编辑
            </Button>
            <Popconfirm
              title={`确认删除出站组 "${row.tag}"？`}
              description={refs.length ? `请先解除引用：${refs.join('、')}` : undefined}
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
        title="sing-box 使用 urltest（自动延迟测速选优）和 selector（策略组）出站类型实现负载均衡与故障转移。创建后可在路由规则或默认出站中直接引用。"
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
          新建出站组
        </Button>
      </Space>

      <Table
        rowKey="__idx"
        size="small"
        scroll={{ x: 720 }}
        pagination={false}
        columns={columns}
        dataSource={groupRows}
        locale={{ emptyText: <Empty description="暂无 urltest / selector 出站组" /> }}
      />

      <Modal
        open={modalOpen}
        title={editingIdx === null ? '新建出站组' : `编辑出站组: ${template.outbounds[editingIdx]?.tag || ''}`}
        width={620}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSave()}
        okText="保存出站组"
        cancelText="取消"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" size="small">
          <div className="mcui-form-grid-2">
            <Form.Item name="tag" label="组标签 (tag)" rules={[{ required: true, whitespace: true }]}>
              <Input placeholder="例如 auto-proxy" />
            </Form.Item>
            <Form.Item name="type" label="组类型" rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'urltest', label: 'urltest (自动测速选优)' },
                  { value: 'selector', label: 'selector (手动策略组)' },
                ]}
              />
            </Form.Item>
          </div>

          <Form.Item
            name="outbounds"
            label="包含成员出站 (outbounds)"
            rules={[{ required: true, message: '请至少选择一个成员出站' }]}
          >
            <Select mode="multiple" placeholder="选择成员出站标签" options={memberOptions} />
          </Form.Item>

          {groupType === 'urltest' ? (
            <>
              <Form.Item name="url" label="测速 URL">
                <Input placeholder="https://www.gstatic.com/generate_204" />
              </Form.Item>
              <div className="mcui-form-grid-2">
                <Form.Item name="interval" label="测速间隔 (interval)">
                  <Input placeholder="3m" />
                </Form.Item>
                <Form.Item name="tolerance" label="延迟容差 (tolerance, ms)">
                  <InputNumber min={0} max={5000} style={{ width: '100%' }} />
                </Form.Item>
              </div>
              <Form.Item name="idle_timeout" label="空闲超时 (idle_timeout，可选)">
                <Input placeholder="30m" />
              </Form.Item>
            </>
          ) : (
            <Form.Item name="default" label="默认选中出站 (default，可选)">
              <Select
                allowClear
                placeholder="留空默认选择第一个成员"
                options={selectedMembers.map((m) => ({ value: m, label: m }))}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </Space>
  );
}
