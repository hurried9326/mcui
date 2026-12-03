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
  const [singboxSource, setSingboxSource] = useState<'default' | 'official' | 'custom'>('default');
  const versionsURL = `/api/cores/${encodeURIComponent(slot.coreType)}/versions${slot.coreType === 'sing-box' && singboxSource === 'official' ? '?source=official' : ''}`;

  const {
    data: versions = [],
    isFetching: loadingVers,
    isError: versionsError,
  } = useQuery({
    queryKey: ['core-versions', slot.coreType, singboxSource],
    queryFn: () => apiRequest<string[]>(versionsURL),
    staleTime: 300_000,
    retry: 1,
  });

  const refreshVersions = async () => {
    try {
      const fresh = await apiRequest<string[]>(`${versionsURL}${versionsURL.includes('?') ? '&' : '?'}refresh=1`);
      qc.setQueryData(['core-versions', slot.coreType, singboxSource], fresh);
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
          ...(slot.coreType === 'sing-box' && (singboxSource === 'official' || (singboxSource === 'custom' && customRepository.trim()))
            ? {
                customRepository: singboxSource === 'official' ? 'SagerNet/sing-box' : customRepository.trim(),
                ...(singboxSource === 'custom' && customAsset.trim() ? { customAsset: customAsset.trim() } : {}),
                ...(singboxSource === 'custom' && customSHA256.trim() ? { customSha256: customSHA256.trim() } : {}),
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <CoreSlotEmblem coreType={slot.coreType} size={30} />
          <div style={{ lineHeight: 1.25, minWidth: 0, flex: 1 }}>
            <Space size={6} wrap>
              <Typography.Text strong className="mcui-nowrap">
                {meta.fullName}
              </Typography.Text>
              {slot.installed && slot.installedVersion && (
                <Tag className="mono" style={{ marginInlineEnd: 0 }}>
                  {slot.installedVersion}
                </Tag>
              )}
              {slot.coreType === 'sing-box' && slot.v2rayApi && (
                <Tag color="green" style={{ marginInlineEnd: 0 }}>
                  按用户统计
                </Tag>
              )}
              <Tag color={stateMeta.tagColor} className="mcui-core-pill" style={{ marginInlineEnd: 0 }}>
                <span className={`mcui-dot mcui-dot-sm ${stateMeta.dotClass}`} />
                <span>{slot.state === 'installing' ? `安装中 ${slot.progressPct}%` : stateMeta.label}</span>
              </Tag>
            </Space>
            <Tooltip title={meta.description}>
              <Typography.Text type="secondary" className="mcui-ellipsis" style={{ fontSize: 11.5, display: 'block', marginTop: 2 }}>
                {meta.description}
              </Typography.Text>
            </Tooltip>
          </div>
        </div>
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
            <Select value={singboxSource} onChange={(value) => { setSingboxSource(value); setSelectedVer(''); }} options={[
              { value: 'default', label: '默认源（支持用户流量统计）' },
              { value: 'official', label: '官方源' },
              { value: 'custom', label: '自定义 GitHub 仓库' },
            ]} />
            {singboxSource === 'official' && <Alert type="warning" showIcon title="官方版仅能粗略统计入站流量，无法按用户准确计量或执行流量配额" />}
            {singboxSource !== 'custom' && versionsError && <Alert type="warning" showIcon title="无法获取所选安装源的版本列表" description="请检查该仓库是否已发布二进制包，或选择其他安装源。" />}
            {singboxSource === 'custom' && <Space wrap style={{ width: '100%' }}>
              <Input
                style={{ minWidth: 220, flex: 1 }}
                placeholder="仓库 owner/repo"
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
            </Space>}
          </Space>
        )}

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          {slot.coreType === 'sing-box' && singboxSource === 'custom' ? (
            <Input
              style={{ minWidth: 190, flex: '1 1 200px' }}
              placeholder="输入仓库的版本标签"
              value={selectedVer}
              onChange={(event) => setSelectedVer(event.target.value)}
            />
          ) : (
            <Select
              style={{ minWidth: 190, flex: '1 1 200px' }}
              loading={loadingVers}
              placeholder={`选择 ${meta.name} 版本 (默认最新)`}
              value={targetVersion || undefined}
              onChange={setSelectedVer}
              options={versions.map((v) => ({ label: v, value: v }))}
            />
          )}
          <Tooltip title={`刷新 ${meta.name} 版本目录`}>
            <Button icon={<SyncOutlined spin={loadingVers} />} onClick={refreshVersions} />
          </Tooltip>
          <Button
            type="primary"
            icon={<CloudDownloadOutlined />}
            disabled={!nodeOnline || slot.state === 'installing' || (slot.coreType === 'sing-box' && singboxSource === 'custom' && (!customRepository.trim() || !selectedVer.trim()))}
            loading={installMutation.isPending}
            onClick={() => installMutation.mutate({ version: targetVersion || 'latest' })}
          >
            {slot.installed ? '切换 / 升级' : `安装 ${meta.name}`}
          </Button>
        </div>

        {slot.installed && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 10,
              borderTop: '1px solid var(--mcui-border)',
            }}
          >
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
            </Space>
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
                卸载内核
              </Button>
            </Popconfirm>
          </div>
        )}
      </Space>
    </Card>
  );
}
