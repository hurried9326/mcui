import { Popover, Space, Tag, Tooltip } from 'antd';
import type { CoreState, CoreType, NodeCore } from './api';
import { getCoreDescriptor, getCoreDisplayState, getVisibleNodeCores } from './cores';

interface CoreSlotEmblemProps {
  coreType: CoreType;
  size?: number;
}

export function CoreSlotEmblem({ coreType, size = 30 }: CoreSlotEmblemProps) {
  const meta = getCoreDescriptor(coreType);
  return (
    <span
      className="mcui-core-emblem"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        color: meta.accentColor,
        background: meta.accentBg,
        fontSize: Math.round(size * 0.44),
      }}
    >
      {meta.shortTag}
    </span>
  );
}

interface CoreStatusBadgeProps {
  coreType: CoreType;
  installed?: boolean;
  version?: string;
  state?: CoreState;
  progressPct?: number;
  errorMsg?: string;
  configHash?: string;
  showStateText?: boolean;
}

export function CoreStatusBadge({
  coreType,
  installed = false,
  version,
  state = 'uninstalled',
  progressPct = 0,
  errorMsg,
  configHash = '',
  showStateText = true,
}: CoreStatusBadgeProps) {
  const meta = getCoreDescriptor(coreType);
  const stateMeta = getCoreDisplayState({
    coreType,
    installed,
    state,
    errorMsg: errorMsg || '',
    configHash,
  });

  const labelText =
    state === 'installing'
      ? `${meta.name} 安装中 ${progressPct}%`
      : installed
        ? showStateText
          ? `${meta.name} ${version || ''} · ${stateMeta.label}`.trim()
          : `${meta.name} ${version || ''}`.trim()
        : `${meta.name} · ${stateMeta.label}`;

  const tooltipTitle = [
    meta.fullName,
    version ? `版本 ${version}` : '未安装',
    `状态: ${stateMeta.label}${state === 'installing' ? ` (${progressPct}%)` : ''}`,
    stateMeta.hint || '',
    errorMsg ? `错误: ${errorMsg}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Tooltip title={tooltipTitle}>
      <Tag color={stateMeta.tagColor} className="mcui-core-pill" style={{ marginInlineEnd: 0 }}>
        <span className={`mcui-dot mcui-dot-sm ${stateMeta.dotClass}`} />
        <span>{labelText}</span>
      </Tag>
    </Tooltip>
  );
}

interface NodeCoreSummaryProps {
  cores?: NodeCore[] | null;
  emptyText?: string;
  maxInline?: number;
  showStateText?: boolean;
}

export function NodeCoreSummary({
  cores,
  emptyText = '未安装内核',
  maxInline = 2,
  showStateText = true,
}: NodeCoreSummaryProps) {
  const visible = getVisibleNodeCores(cores);

  if (visible.length === 0) {
    return (
      <Tag color="default" style={{ marginInlineEnd: 0 }}>
        {emptyText}
      </Tag>
    );
  }

  const inline = visible.slice(0, maxInline);
  const overflow = visible.slice(maxInline);

  return (
    <Space size={4} wrap>
      {inline.map((c) => (
        <CoreStatusBadge
          key={c.coreType}
          coreType={c.coreType}
          installed={c.installed}
          version={c.installedVersion}
          state={c.state}
          progressPct={c.progressPct}
          errorMsg={c.errorMsg}
          configHash={c.configHash}
          showStateText={showStateText}
        />
      ))}
      {overflow.length > 0 && (
        <Popover
          title={`全部内核 (${visible.length})`}
          content={
            <Space orientation="vertical" size={6}>
              {visible.map((c) => (
                <CoreStatusBadge
                  key={c.coreType}
                  coreType={c.coreType}
                  installed={c.installed}
                  version={c.installedVersion}
                  state={c.state}
                  progressPct={c.progressPct}
                  errorMsg={c.errorMsg}
                  configHash={c.configHash}
                  showStateText
                />
              ))}
            </Space>
          }
        >
          <Tag style={{ cursor: 'pointer', marginInlineEnd: 0 }}>+{overflow.length}</Tag>
        </Popover>
      )}
    </Space>
  );
}
