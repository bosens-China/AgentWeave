import { Tooltip } from 'antd'
import type {
  ResourceTargetStatus,
  TargetSyncStatus,
} from '@agentweave/protocol'

const statusBadge: Record<
  ResourceTargetStatus,
  { label: string; dot: string; text: string }
> = {
  partial: {
    label: '部分交付',
    dot: 'bg-[#f59e0b]',
    text: 'text-[var(--aw-text-muted)]',
  },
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
  error: { label: '无法分发', dot: 'bg-[#ef4444]', text: 'text-[#ef4444]' },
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
      ? (targetStatus?.errors?.[itemKey] ?? targetStatus?.error ?? '无法分发')
      : status === 'partial'
        ? '可交付组件已对齐，其余组件缺少适配'
        : status === 'outdated'
          ? plugins
            ? `与插件 ${plugins} 版本不同，分发时默认保留现状`
            : detail?.action === 'overwrite'
              ? '预览包含覆盖已有内容的变更'
              : '请查看分发预览中的差异或冲突'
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
