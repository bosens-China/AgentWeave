import { Tag } from 'antd'
import type { TableProps } from 'antd'
import type {
  ResourceKind,
  Scope,
  SyncChange,
  SyncMode,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { KindTag } from '../../components/shared'
import { resourceKinds } from '../../lib/resource-kinds'
import { ChangeFlags } from './dialog/sync-plan-details'

export type SyncRequest = Scope & {
  preselectTargetIds?: string[]
  all?: boolean
  mode?: SyncMode
}

export function modeOf(scope: SyncRequest): SyncMode {
  return scope.mode ?? (scope.keys ? 'selected' : 'reconcile')
}

export const transportNames = {
  stdio: 'stdio',
  'streamable-http': 'Streamable HTTP',
  sse: '旧版 SSE',
}

export const actionNames = {
  add: { name: '新增', color: 'green' },
  overwrite: { name: '覆盖', color: 'orange' },
  delete: { name: '删除', color: 'red' },
}

export function describeSyncAction(change: SyncChange): {
  name: string
  color: string
} {
  if (change.detail === 'unregister') return { name: '取消注册', color: 'red' }
  if (change.detail === 'update-block')
    return { name: '更新受管块', color: 'blue' }
  return actionNames[change.action] ?? { name: change.action, color: 'default' }
}

export const syncChangeColumns: TableProps<SyncChange>['columns'] = [
  {
    title: '操作',
    dataIndex: 'action',
    width: 96,
    render: (_, row) => {
      const info = describeSyncAction(row)
      return (
        <Tag variant="filled" color={info.color} className="m-0!">
          {info.name}
        </Tag>
      )
    },
  },
  {
    title: '资源',
    render: (_, row) => (
      <div className="wrap-anywhere">
        <span className="font-medium">{row.name}</span>{' '}
        <KindTag kind={row.kind} />
        <div className="text-muted text-xs mt-0.5 font-mono">{row.path}</div>
        {row.detail === 'update-block' && (
          <div className="text-xs text-muted">
            仅更新 AgentWeave 受管块，保留区块外原有内容
          </div>
        )}
        <ChangeFlags change={row} />
      </div>
    ),
  },
]

export function keyKind(key: string): ResourceKind | null {
  const leaf = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key
  const colon = leaf.indexOf(':')
  if (colon <= 0) return null
  const prefix = leaf.slice(0, colon)
  return Object.hasOwn(resourceKinds, prefix) ? (prefix as ResourceKind) : null
}

export function scopeForTarget(scope: SyncRequest, target: Target) {
  const kinds = scope.kinds.filter((kind) =>
    (target.deliveryKinds ?? target.kinds).includes(kind),
  )
  const skippedKinds = scope.kinds.filter(
    (kind) => !(target.deliveryKinds ?? target.kinds).includes(kind),
  )
  const keys = scope.keys?.filter((key) => {
    const kind = keyKind(key)
    return !kind || (target.deliveryKinds ?? target.kinds).includes(kind)
  })
  return { kinds, skippedKinds, keys }
}

/** 把界面上的分发意图翻译成服务端请求体（对齐模式不带 keys）。 */
export function syncArgsFor(scope: SyncRequest, target: Target) {
  const { kinds, keys, skippedKinds } = scopeForTarget(scope, target)
  const mode = modeOf(scope)
  return {
    kinds,
    skippedKinds,
    mode,
    ...(mode === 'selected' ? { keys } : {}),
  }
}

export type TargetStatusSummary = {
  missing: number
  partial: number
  outdated: number
  synced: number
  error: number
  extras: number
  platformError: boolean
  known: boolean
}

export function summarizeTargetStatus(
  target: Target,
  scope: SyncRequest,
  statusEntry?: TargetSyncStatus,
): TargetStatusSummary {
  if (!statusEntry)
    return {
      partial: 0,
      missing: 0,
      outdated: 0,
      synced: 0,
      error: 0,
      extras: 0,
      platformError: false,
      known: false,
    }
  const keysToCheck = scope.keys
    ? scope.keys.filter((key) => {
        const kind = keyKind(key)
        return !kind || (target.deliveryKinds ?? target.kinds).includes(kind)
      })
    : Object.keys(statusEntry.statuses).filter((key) => {
        const kind = keyKind(key)
        return !kind || scope.kinds.includes(kind)
      })
  let partial = 0
  let missing = 0
  let outdated = 0
  let synced = 0
  let error = 0
  for (const key of keysToCheck) {
    const status = statusEntry.statuses[key]
    if (status === 'missing') missing += 1
    else if (status === 'outdated') outdated += 1
    else if (status === 'partial') partial += 1
    else if (status === 'synced') synced += 1
    else if (status === 'error') error += 1
  }
  return {
    partial,
    missing,
    outdated,
    synced,
    error,
    extras:
      modeOf(scope) === 'reconcile'
        ? (statusEntry.extras ?? []).filter((item) =>
            scope.kinds.includes(item.kind),
          ).length
        : 0,
    platformError: Boolean(statusEntry.error),
    known:
      !statusEntry.error &&
      keysToCheck.every((key) => Boolean(statusEntry.statuses[key])) &&
      (modeOf(scope) !== 'reconcile' || statusEntry.extras !== undefined),
  }
}

export function canSelectTarget(
  scope: SyncRequest,
  summary?: TargetStatusSummary,
) {
  return (
    modeOf(scope) !== 'reconcile' ||
    !summary?.known ||
    summary.missing +
      summary.outdated +
      summary.error +
      summary.partial +
      summary.extras >
      0
  )
}
