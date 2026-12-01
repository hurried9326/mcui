import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Input,
  Popconfirm,
  Progress,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  ApartmentOutlined,
  BranchesOutlined,
  CaretRightOutlined,
  CloudDownloadOutlined,
  CodeOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, type CoreType, type NodeCore } from './api';
import { CoreSlotEmblem } from './CoreWidgets';
import { getCoreDescriptor, getCoreDisplayState } from './cores';

interface CoreSlotCardProps {
  nodeId: number;
  nodeOnline: boolean;
  slot: NodeCore;
  onOpenLogs: (coreType: CoreType) => void;
  onOpenInbounds: (coreType: CoreType) => void;
  onOpenRouting?: () => void;
  onOpenSingboxRouting?: () => void;
}

export default function CoreSlotCard({
  nodeId,
  nodeOnline,
  slot,
  onOpenLogs,
  onOpenInbounds,
  onOpenRouting,
  onOpenSingboxRouting,
}: CoreSlotCardProps) {
  const qc = useQueryClient();
  const meta = getCoreDescriptor(slot.coreType);
  const stateMeta = getCoreDisplayState(slot);
  const [selectedVer, setSelectedVer] = useState<string>('');
  const [customRepository, setCustomRepository] = useState('');
  const [customAsset, setCustomAsset] = useState('');
  const [customSHA256, setCustomSHA256] = useState('');

  const {
    data: versions = [],
    isFetching: loadingVers,
  } = useQuery({
    queryKey: ['core-versions', slot.coreType],
    queryFn: () => apiRequest<string[]>(`/api/cores/${encodeURIComponent(slot.coreType)}/versions`),
    staleTime: 300_000,
    retry: 1,
  });

  const refreshVersions = async () => {
    try {
      const fresh = await apiRequest<string[]>(`/api/cores/${encodeURIComponent(slot.coreType)}/versions?refresh=1`);
      qc.setQueryData(['core-versions', slot.coreType], fresh);
      message.success(`${meta.name} 版本列表已刷新`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : `刷新 ${meta.name} 版本失败`);
    }
  };

  const installMutation = useMutation({
    mutationFn: (values: { version: string }) =>
      apiRequest(`/api/nodes/${nodeId}/cores/install`, {
        method: 'POST',
        body: JSON.stringify({
          coreType: slot.coreType,
          version: values.version,
          ...(slot.coreType === 'sing-box' && customRepository.trim()
            ? {
                customRepository: customRepository.trim(),
                ...(customAsset.trim() ? { customAsset: customAsset.trim() } : {}),
                ...(customSHA256.trim() ? { customSha256: customSHA256.trim() } : {}),
              }
            : {}),
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nodes'] });
      message.success(`已向 Agent 下发 ${meta.name} 安装指令`);
    },
    onError: (e: Error) => message.error(e.message),
  });

  const actionMutation = useMutation({
    mutationFn: (action: 'start' | 'stop' | 'restart') =>
      apiRequest(`/api/nodes/${nodeId}/cores/action`, {
        method: 'POST',
        body: JSON.stringify({ coreType: slot.coreType, action }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nodes'] });
      message.success(`${meta.name} 操作成功`);
    },
    onError: (e: Error) => message.error(e.message),
  });

  const uninstallMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/api/nodes/${nodeId}/cores/uninstall`, {
        method: 'POST',
        body: JSON.stringify({ coreType: slot.coreType }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['nodes'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
      message.success(`${meta.name} 内核已卸载`);
    },
    onError: (e: Error) => message.error(e.message),
  });

  const targetVersion = selectedVer || versions[0] || '';

  return (
    <Card
      className="mcui-core-slot-card"
      size="small"
      title={
        <Space size={10}>
          <CoreSlotEmblem coreType={slot.coreType} size={30} />
          <div style={{ lineHeight: 1.25 }}>
            <Space size={6} wrap>
              <Typography.Text strong>{meta.fullName}</Typography.Text>
              {slot.installed && slot.installedVersion && (
                <Tag className="mono" style={{ marginInlineEnd: 0 }}>
                  {slot.installedVersion}
                </Tag>
              )}
              {slot.coreType === 'sing-box' && slot.v2rayApi && (
                <Tag color="green" style={{ marginInlineEnd: 0 }}>按用户精确统计</Tag>
              )}
              <Tag color={stateMeta.tagColor} className="mcui-core-pill" style={{ marginInlineEnd: 0 }}>
                <span className={`mcui-dot mcui-dot-sm ${stateMeta.dotClass}`} />
                <span>{slot.state === 'installing' ? `安装中 ${slot.progressPct}%` : stateMeta.label}</span>
              </Tag>
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: 11.5, display: 'block' }}>
              {meta.description}
            </Typography.Text>
          </div>
        </Space>
      }
      extra={
        slot.installed && (
          <Space size={4} wrap>
            <Button size="small" icon={<ApartmentOutlined />} onClick={() => onOpenInbounds(slot.coreType)}>
              入站
            </Button>
            {slot.coreType === 'xray' && onOpenRouting && (
              <Button size="small" icon={<BranchesOutlined />} onClick={onOpenRouting}>
                路由
              </Button>
            )}
            {slot.coreType === 'sing-box' && onOpenSingboxRouting && (
              <Button size="small" icon={<BranchesOutlined />} onClick={onOpenSingboxRouting}>
                路由
              </Button>
            )}
            <Button size="small" icon={<CodeOutlined />} onClick={() => onOpenLogs(slot.coreType)}>
              日志
            </Button>
          </Space>
        )
      }
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {slot.errorMsg && <Alert type="error" showIcon title={slot.errorMsg} />}

        {stateMeta.awaitingConfig && stateMeta.hint && (
          <Alert
            type="info"
            showIcon
            title={`${meta.fullName} 已安装，当前未启动`}
            description={stateMeta.hint}
            action={
              <Button size="small" type="primary" ghost onClick={() => onOpenInbounds(slot.coreType)}>
                去添加入站
              </Button>
            }
          />
        )}

        {slot.state === 'installing' && (
          <div>
            <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
              正在下载并校验 {meta.fullName} 二进制...
            </Typography.Text>
            <Progress percent={slot.progressPct || 15} status="active" size="small" style={{ marginTop: 4 }} />
          </div>
        )}

        {slot.coreType === 'sing-box' && (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              自定义 GitHub 仓库可用于带 with_v2ray_api 的构建。发布包由 Master 校验后经 Yamux 下发。
            </Typography.Text>
            <Space wrap style={{ width: '100%' }}>
              <Input
                style={{ minWidth: 220, flex: 1 }}
                placeholder="仓库 owner/repo，默认官方仓库"
                value={customRepository}
                onChange={(event) => setCustomRepository(event.target.value)}
              />
              <Input
                style={{ minWidth: 220, flex: 1 }}
                placeholder="自定义包名，可留空使用标准包名"
                value={customAsset}
                onChange={(event) => setCustomAsset(event.target.value)}
              />
              <Input
                style={{ minWidth: 260, flex: 1 }}
                placeholder="SHA-256，可留空使用 GitHub 发布摘要"
                value={customSHA256}
                onChange={(event) => setCustomSHA256(event.target.value)}
              />
            </Space>
          </Space>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <Space size={8} wrap style={{ flex: 1, minWidth: 230 }}>
            <Select
              style={{ minWidth: 200, flex: 1 }}
              loading={loadingVers}
              placeholder={`选择 ${meta.name} 版本 (默认最新)`}
              value={targetVersion || undefined}
              onChange={setSelectedVer}
              options={versions.map((v) => ({ label: v, value: v }))}
            />
            <Tooltip title={`刷新 ${meta.name} 版本目录`}>
              <Button icon={<SyncOutlined spin={loadingVers} />} onClick={refreshVersions} />
            </Tooltip>
            <Button
              type="primary"
              icon={<CloudDownloadOutlined />}
              disabled={!nodeOnline || slot.state === 'installing'}
              loading={installMutation.isPending}
              onClick={() => installMutation.mutate({ version: targetVersion || 'latest' })}
            >
              {slot.installed ? '切换 / 升级' : `安装 ${meta.name}`}
            </Button>
          </Space>

          {slot.installed && (
            <Space size={6} wrap>
              {slot.state !== 'running' && (
                <Tooltip title={stateMeta.awaitingConfig ? stateMeta.hint : undefined}>
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<CaretRightOutlined />}
                    disabled={!nodeOnline || slot.state === 'installing' || stateMeta.awaitingConfig}
                    loading={actionMutation.isPending}
                    onClick={() => actionMutation.mutate('start')}
                  >
                    启动
                  </Button>
                </Tooltip>
              )}
              <Tooltip title={stateMeta.awaitingConfig ? stateMeta.hint : undefined}>
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  disabled={!nodeOnline || slot.state === 'installing' || stateMeta.awaitingConfig}
                  loading={actionMutation.isPending}
                  onClick={() => actionMutation.mutate('restart')}
                >
                  重启
                </Button>
              </Tooltip>
              {slot.state === 'running' && (
                <Button
                  size="small"
                  icon={<PoweroffOutlined />}
                  disabled={!nodeOnline}
                  loading={actionMutation.isPending}
                  onClick={() => actionMutation.mutate('stop')}
                >
                  停止
                </Button>
              )}
              <Popconfirm
                title={`确认卸载该节点上的 ${meta.fullName} 内核？(需先清空该内核下的入站)`}
                onConfirm={() => uninstallMutation.mutate()}
              >
                <Button
                  size="small"
                  danger
                  disabled={!nodeOnline || slot.state === 'installing'}
                  loading={uninstallMutation.isPending}
                >
                  卸载
                </Button>
              </Popconfirm>
            </Space>
          )}
        </div>
      </Space>
    </Card>
  );
}
