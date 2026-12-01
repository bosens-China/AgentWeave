import { Spin, Tooltip } from 'antd'
import type {
  Resource,
  ResourceTargetStatus,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { resourceKey } from '../../lib/api'

const dotColor: Record<ResourceTargetStatus, string> = {
  partial: 'bg-[#f59e0b]',
  synced: 'bg-[#10b981]',
  outdated: 'bg-[#f59e0b]',
  missing: 'bg-[#d4d4d8]',
  error: 'bg-[#ef4444]',
}

const statusText: Record<ResourceTargetStatus, string> = {
  partial: '部分组件未交付',
  synced: '已同步',
  outdated: '有差异，点击更新',
  missing: '未安装，点击分发',
  error: '无法分发',
}

const statusRank: Record<ResourceTargetStatus, number> = {
  error: 0,
  outdated: 1,
  missing: 2,
  partial: 3,
  synced: 4,
}

export function PlatformDots({
  resource,
  targets,
  syncByTarget,
  syncChecking,
  hasSyncStatuses,
  onPickTarget,
}: {
  resource: Resource
  targets: Target[]
  syncByTarget: Map<string, TargetSyncStatus>
  syncChecking: boolean
  hasSyncStatuses: boolean
  onPickTarget: (targetId?: string) => void
}) {
  const supported = targets.filter((t) =>
    (t.deliveryKinds ?? t.kinds).includes(resource.kind),
  )
  if (!supported.length) return null
  if (syncChecking && !hasSyncStatuses)
    return <Spin size="small" className="opacity-60" />

  const key = resourceKey(resource)
  const entries = supported.flatMap((target) => {
    const entry = syncByTarget.get(target.id)
    const status = entry?.statuses[key]
    if (!status) return []
    const reason =
      status === 'error' ? (entry?.errors?.[key] ?? entry?.error) : undefined
    const provided = entry?.providedByPlugin?.[key]
    const conflict = entry?.pluginConflicts?.[key]
    const label = conflict?.length
      ? `与插件 ${conflict.join('、')} 版本不同`
      : provided?.length && status === 'synced'
        ? `由插件 ${provided.join('、')} 提供`
        : entry?.details?.[key]?.sharedPath
          ? '已通过共享目录提供 · ' + entry.details[key].sharedPath
          : statusText[status]
    return [{ target, status, reason, label }]
  })
  const sorted =
    entries.length <= 4
      ? entries
      : [...entries].sort((a, b) => statusRank[a.status] - statusRank[b.status])
  const shown = entries.length <= 4 ? sorted : sorted.slice(0, 3)
  const hiddenCount = entries.length - shown.length

  return (
    <div className="flex items-center gap-1.5 flex-wrap justify-end">
      {shown.map(({ target, status, reason, label }) => (
        <Tooltip
          key={target.id}
          title={
            reason
              ? `${target.name} · ${label}：${reason}`
              : `${target.name} · ${label}`
          }
        >
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onPickTarget(target.id)
            }}
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs cursor-pointer transition-colors border border-solid ${
              status === 'missing'
                ? 'bg-transparent border-dashed border-[var(--aw-border)] text-[var(--aw-text-muted)] hover:border-[var(--aw-text-secondary)] hover:text-[var(--aw-text)]'
                : status === 'error'
                  ? 'bg-[#ef4444]/10 border-[#ef4444]/35 text-[#ef4444] hover:bg-[#ef4444]/15'
                  : status === 'outdated' || status === 'partial'
                    ? 'bg-[#f59e0b]/12 border-[#f59e0b]/35 text-[var(--aw-kind-instructions-fg)] hover:bg-[#f59e0b]/20'
                    : 'bg-[var(--aw-subtle)] border-[var(--aw-border)] text-[var(--aw-text-secondary)] hover:text-[var(--aw-text)]'
            }`}
          >
            <span
              className={`inline-block size-1.5 rounded-full shrink-0 ${dotColor[status]}`}
            />
            <span>{target.name}</span>
          </button>
        </Tooltip>
      ))}
      {hiddenCount > 0 && (
        <Tooltip
          title={entries
            .map(({ target, label }) => `${target.name}：${label}`)
            .join(' · ')}
        >
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onPickTarget()
            }}
            className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-[var(--aw-subtle)] text-[var(--aw-text-secondary)] border-0 cursor-pointer hover:bg-[var(--aw-hover)]"
          >
            +{hiddenCount}
          </button>
        </Tooltip>
      )}
    </div>
  )
}
