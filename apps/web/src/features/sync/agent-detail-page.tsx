import { useMemo, useState } from 'react'
import { Button, Empty, Segmented, Spin, Tooltip } from 'antd'
import { CheckCircleOutlined, SendOutlined } from '@ant-design/icons'
import type {
  Overview,
  ResourceKind,
  ResourceTargetStatus,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { KindIcon, KindTag, PageFailure } from '../../components/shared'
import { resourceKey } from '../../lib/api'
import { kindOptions, resourceKinds } from '../../lib/resource-kinds'
import { transportNames, type SyncRequest } from './sync-shared'

type StatusTab = 'pending' | 'synced' | 'all'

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

export function AgentDetailPage({
  target,
  data,
  targetStatus,
  checking,
  syncError,
  onRetrySync,
  onPreview,
}: {
  target: Target | null
  data: Overview
  targetStatus?: TargetSyncStatus
  checking: boolean
  syncError: string
  onRetrySync: () => void
  onPreview: (scope: SyncRequest) => void
}) {
  const [statusTab, setStatusTab] = useState<StatusTab>('pending')
  const [kindFilter, setKindFilter] = useState<ResourceKind | 'all'>('all')

  const supportedResources = useMemo(
    () =>
      target ? data.resources.filter((r) => target.kinds.includes(r.kind)) : [],
    [data.resources, target],
  )

  const items = useMemo(
    () =>
      supportedResources.map((resource) => {
        const key = resourceKey(resource)
        const status: ResourceTargetStatus =
          targetStatus?.statuses[key] ?? 'missing'
        return { resource, key, status }
      }),
    [supportedResources, targetStatus],
  )

  const pendingItems = useMemo(
    () =>
      items.filter(
        ({ status }) =>
          status === 'missing' || status === 'outdated' || status === 'error',
      ),
    [items],
  )
  const scopedPending = useMemo(
    () =>
      kindFilter === 'all'
        ? pendingItems
        : pendingItems.filter(({ resource }) => resource.kind === kindFilter),
    [pendingItems, kindFilter],
  )
  const syncedCount = items.length - pendingItems.length

  const visible = useMemo(
    () =>
      items.filter(({ resource, status }) => {
        if (kindFilter !== 'all' && resource.kind !== kindFilter) return false
        if (statusTab === 'pending')
          return (
            status === 'missing' || status === 'outdated' || status === 'error'
          )
        if (statusTab === 'synced') return status === 'synced'
        return true
      }),
    [items, kindFilter, statusTab],
  )

  if (!target) {
    return (
      <div className="w-full rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-16">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="未检测到已安装的 Agent"
        />
      </div>
    )
  }

  const supportedKindOptions = kindOptions.filter(({ value }) =>
    target.kinds.includes(value),
  )

  return (
    <div className="w-full flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented<StatusTab>
            value={statusTab}
            onChange={setStatusTab}
            options={[
              { label: `待同步 (${pendingItems.length})`, value: 'pending' },
              { label: `已同步 (${syncedCount})`, value: 'synced' },
              { label: `全部 (${items.length})`, value: 'all' },
            ]}
          />
          {supportedKindOptions.length > 1 && (
            <Segmented<ResourceKind | 'all'>
              value={kindFilter}
              onChange={setKindFilter}
              options={[
                { label: '全部分类', value: 'all' },
                ...supportedKindOptions,
              ]}
            />
          )}
        </div>

        <Button
          type="primary"
          icon={<SendOutlined />}
          disabled={!scopedPending.length}
          onClick={() =>
            onPreview({
              kinds: [
                ...new Set(scopedPending.map(({ resource }) => resource.kind)),
              ],
              keys: scopedPending.map(({ key }) => key),
              preselectTargetIds: [target.id],
            })
          }
        >
          {scopedPending.length
            ? `分发待同步${kindFilter === 'all' ? '' : ` ${resourceKinds[kindFilter].label}`}到 ${target.name}（${scopedPending.length}）`
            : `${target.name} 已全部同步`}
        </Button>
      </div>

      {syncError && !targetStatus ? (
        <PageFailure
          title="无法检查平台同步状态"
          error={syncError}
          onRetry={onRetrySync}
        />
      ) : checking && !targetStatus ? (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-16 flex items-center justify-center gap-2 text-sm text-[var(--aw-text-muted)]">
          <Spin />
          <span>正在检查 {target.name} 同步状态…</span>
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-14 px-6">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              statusTab === 'pending' && items.length > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-[#10b981]">
                  <CheckCircleOutlined />
                  {target.name} 已同步当前分类下的全部中央仓库资源
                </span>
              ) : (
                '当前筛选条件下暂无资源'
              )
            }
          />
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] max-h-[calc(100vh-250px)] overflow-y-auto">
          {visible.map(({ resource, key, status }, index) => {
            const meta = data.resourceMeta[key]
            const badge = statusBadge[status]
            return (
              <div
                key={key}
                className={`flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-[var(--aw-surface-hover)] ${
                  index > 0
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <KindIcon kind={resource.kind} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                        {resource.name}
                      </span>
                      <KindTag kind={resource.kind} />
                    </div>
                    {meta?.description && (
                      <div
                        className="text-xs text-[var(--aw-text-muted)] mt-0.5 truncate"
                        title={meta.description}
                      >
                        {meta.description}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  {status === 'error' &&
                  (targetStatus?.errors?.[key] ?? targetStatus?.error) ? (
                    <Tooltip
                      title={targetStatus?.errors?.[key] ?? targetStatus?.error}
                    >
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs ${badge.text}`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${badge.dot}`}
                        />
                        <span>{badge.label}</span>
                      </span>
                    </Tooltip>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs ${badge.text}`}
                    >
                      <span className={`size-1.5 rounded-full ${badge.dot}`} />
                      <span>{badge.label}</span>
                    </span>
                  )}
                  {status !== 'synced' && (
                    <Button
                      icon={<SendOutlined />}
                      onClick={() =>
                        onPreview({
                          kinds: [resource.kind],
                          keys: [key],
                          preselectTargetIds: [target.id],
                        })
                      }
                    >
                      分发
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {(target.mcpTransports || target.instructionsPaths) && (
        <section className="flex flex-col gap-2">
          <div className="px-1 text-xs font-medium text-[var(--aw-text-muted)]">
            平台能力
          </div>
          <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
            {target.mcpTransports && (
              <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <span className="text-[var(--aw-text-secondary)]">
                  MCP 连接方式
                </span>
                <Tooltip title={`MCP 协议基准版本 ${data.mcpProtocolBaseline}`}>
                  <span className="text-[var(--aw-text)]">
                    {target.mcpTransports
                      .map((transport) => transportNames[transport])
                      .join('、')}
                  </span>
                </Tooltip>
              </div>
            )}
            {target.instructionsPaths && (
              <div
                className={`flex items-start justify-between gap-4 px-4 py-3 text-sm ${
                  target.mcpTransports
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <span className="text-[var(--aw-text-secondary)] shrink-0">
                  全局指令路径
                </span>
                <div className="flex flex-col items-end gap-1 min-w-0">
                  {target.instructionsPaths.map((path) => (
                    <span
                      key={path}
                      className="text-xs font-mono text-[var(--aw-text-secondary)] wrap-anywhere text-right"
                    >
                      {path}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
