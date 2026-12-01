import { Tooltip } from 'antd'
import type {
  ResourceTargetStatus,
  TargetSyncStatus,
} from '@agentweave/protocol'

const statusBadge: Record<
  ResourceTargetStatus,
  { label: string; dot: string; text: string }
> = {
  synced: {
    label: '已同步',
    dot: 'bg-[#10b981]',
    text: 'text-[var(--aw-text-muted)]',
  },
  outdated: {
    label: '有差异',
    dot: 'bg-[#f59e0b]',
    text: 'text-[var(--aw-kind-instructions-fg)]',
  },
  missing: {
    label: '未安装',
    dot: 'bg-[#d4d4d8]',
    text: 'text-[var(--aw-text-muted)]',
  },
  error: { label: '检查失败', dot: 'bg-[#ef4444]', text: 'text-[#ef4444]' },
}

function StatusHint({
  status,
  itemKey,
  targetStatus,
}: {
  status: ResourceTargetStatus
  itemKey: string
  targetStatus?: TargetSyncStatus
}) {
  const detail = targetStatus?.details?.[itemKey]
  const plugins = detail?.plugins?.join('、')
  const provided = targetStatus?.providedByPlugin?.[itemKey]?.join('、')
  const message =
    status === 'error'
      ? (targetStatus?.errors?.[itemKey] ?? targetStatus?.error ?? '检查失败')
      : status === 'outdated'
        ? plugins
          ? `与插件 ${plugins} 版本不同，分发时默认保留现状`
          : '中央仓库与平台内容不一致，分发将覆盖'
        : status === 'missing'
          ? '平台尚未安装该资源，分发将新增'
          : provided
            ? `由插件 ${provided} 提供`
            : detail?.sharedPath
              ? '已通过共享目录提供 · ' + detail.sharedPath
              : '与中央仓库一致'
  const path =
    status === 'outdated' || status === 'missing' ? detail?.path : undefined
  return (
    <span className="flex flex-col gap-0.5">
      <span>{message}</span>
      {path && (
        <span className="font-mono text-[11px] wrap-anywhere">{path}</span>
      )}
    </span>
  )
}

export function StatusBadge({
  status,
  itemKey,
  targetStatus,
}: {
  status: ResourceTargetStatus
  itemKey: string
  targetStatus?: TargetSyncStatus
}) {
  const badge = statusBadge[status]
  return (
    <Tooltip
      trigger={['hover', 'focus']}
      title={
        <StatusHint
          status={status}
          itemKey={itemKey}
          targetStatus={targetStatus}
        />
      }
    >
      <span
        tabIndex={0}
        className={`inline-flex items-center gap-1.5 rounded text-xs cursor-help ${badge.text}`}
      >
        <span className={`size-1.5 rounded-full ${badge.dot}`} />
        <span>{badge.label}</span>
      </span>
    </Tooltip>
  )
}
