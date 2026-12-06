import { Popover, Space, Tag, Tooltip } from 'antd';
import type { CoreState, CoreType, NodeCore } from './api';
import { getCoreDescriptor, getCoreDisplayState, getVisibleNodeCores } from './cores';
import { useI18n } from './i18n';

interface CoreSlotEmblemProps {
  coreType: CoreType;
  size?: number;
}

export function CoreSlotEmblem({ coreType, size = 30 }: CoreSlotEmblemProps) {
  const { tx } = useI18n();
  const meta = getCoreDescriptor(coreType, tx);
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
  const { tx } = useI18n();
  const meta = getCoreDescriptor(coreType, tx);
  const stateMeta = getCoreDisplayState(
    {
      coreType,
      installed,
      state,
      errorMsg: errorMsg || '',
      configHash,
    },
    tx,
  );

  const labelText =
    state === 'installing'
      ? `${meta.name} ${tx('安装中', 'Installing')} ${progressPct}%`
      : installed
        ? showStateText
          ? `${meta.name} ${version || ''} · ${stateMeta.label}`.trim()
          : `${meta.name} ${version || ''}`.trim()
        : `${meta.name} · ${stateMeta.label}`;

  const tooltipTitle = [
    meta.fullName,
    version ? `${tx('版本', 'Version')} ${version}` : tx('未安装', 'Uninstalled'),
    `${tx('状态', 'State')}: ${stateMeta.label}${state === 'installing' ? ` (${progressPct}%)` : ''}`,
    stateMeta.hint || '',
    errorMsg ? `${tx('错误', 'Error')}: ${errorMsg}` : '',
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
  emptyText,
  maxInline = 2,
  showStateText = true,
}: NodeCoreSummaryProps) {
  const { tx } = useI18n();
  const visible = getVisibleNodeCores(cores);

  if (visible.length === 0) {
    return (
      <Tag color="default" style={{ marginInlineEnd: 0 }}>
        {emptyText ?? tx('未安装内核', 'No core installed')}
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
          title={`${tx('全部内核', 'All Cores')} (${visible.length})`}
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
