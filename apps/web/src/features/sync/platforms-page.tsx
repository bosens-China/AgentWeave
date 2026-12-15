import { useCallback, useEffect, useState } from 'react'
import { isPendingStatus } from '@agentweave/protocol'
import type {
  Overview,
  PluginCleanupResult,
  ResourceKind,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { Alert, App, Button, Popconfirm, Tag } from 'antd'
import {
  DeleteOutlined,
  DesktopOutlined,
  PlusOutlined,
  RightOutlined,
  SendOutlined,
} from '@ant-design/icons'
import { PageFailure } from '../../components/shared'
import { errorMessage, request, resourceKey } from '../../lib/api'
import type { SyncRequest } from './sync-shared'
import { AddNpmPluginModal } from './add-npm-plugin-modal'
import { PluginCleanupModal } from './plugin-cleanup-modal'

const KIND_LABELS: Record<ResourceKind, string> = {
  plugin: '插件',
  skill: 'Skills',
  mcp: 'MCP',
  instructions: '全局规则',
}

const PLUGIN_SUPPORT_META: Record<
  NonNullable<Target['pluginSupport']>,
  { label: string; color: string }
> = {
  full: { label: '原生插件', color: 'cyan' },
  partial: { label: '部分插件', color: 'geekblue' },
  none: { label: '拆包复用', color: 'default' },
}

function capabilityKinds(target: Target): ResourceKind[] {
  const all = target.deliveryKinds ?? target.kinds
  const order: ResourceKind[] = ['plugin', 'skill', 'mcp', 'instructions']
  return order.filter((k) => all.includes(k))
}

export function PlatformsPage({
  data,
  syncStatuses,
  syncError,
  onRetrySync,
  onPreviewSync,
  onOpenDetail,
  onChanged,
}: {
  data: Overview
  syncStatuses: TargetSyncStatus[]
  syncError: string
  onRetrySync: () => void
  onPreviewSync: (scope: SyncRequest) => void
  onOpenDetail?: (targetId: string) => void
  onChanged: () => Promise<void>
}) {
  const { message } = App.useApp()
  const [addOpen, setAddOpen] = useState(false)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupPreview, setCleanupPreview] =
    useState<PluginCleanupResult | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)

  const loadCleanup = useCallback(async () => {
    try {
      setCleanupPreview(await request('inspect-plugin-cleanup', {}))
    } catch {
      setCleanupPreview(null)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    request('inspect-plugin-cleanup', {})
      .then((res) => {
        if (!cancelled) setCleanupPreview(res)
      })
      .catch(() => {
        if (!cancelled) setCleanupPreview(null)
      })
    return () => {
      cancelled = true
    }
  }, [data.targets.length, syncStatuses])
  const cleanupCountByTarget = new Map<string, number>()
  for (const item of cleanupPreview?.items ?? []) {
    cleanupCountByTarget.set(
      item.targetId,
      (cleanupCountByTarget.get(item.targetId) ?? 0) + 1,
    )
  }
  const syncByTarget = new Map(
    syncStatuses.map((item) => [item.targetId, item]),
  )

  function openCleanupModal() {
    setCleanupOpen(true)
    void loadCleanup()
  }

  async function handleRemove(target: Target) {
    setRemovingId(target.id)
    try {
      await request('delete-adapter', { id: target.id })
      message.success(`已移除平台适配器 ${target.name}`)
      await onChanged()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <div className="w-full flex flex-col gap-4">
      {syncError && (
        <PageFailure
          title="无法检查平台同步状态"
          error={syncError}
          onRetry={onRetrySync}
        />
      )}

      {(data.adapterDiagnostics ?? []).length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="部分外部平台适配器加载失败"
          description={
            <div className="flex flex-col gap-1 text-xs">
              {(data.adapterDiagnostics ?? []).map((item) => (
                <div key={`${item.source}:${item.id}`}>
                  <strong className="font-mono">{item.source}</strong>：
                  {item.error}
                </div>
              ))}
            </div>
          }
        />
      )}

      {((cleanupPreview?.items.length ?? 0) > 0 ||
        (cleanupPreview?.warnings?.length ?? 0) > 0) && (
        <Alert
          type={cleanupPreview?.warnings?.length ? 'warning' : 'info'}
          showIcon
          title={
            (cleanupPreview?.items.length ?? 0) > 0
              ? `检测到 ${cleanupPreview?.items.length} 项已核实的旧插件或临时目录残留`
              : cleanupPreview?.warnings?.[0]
          }
          action={
            (cleanupPreview?.items.length ?? 0) > 0 ? (
              <Button size="small" onClick={openCleanupModal}>
                预览并清理
              </Button>
            ) : undefined
          }
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-[var(--aw-text-muted)]">
          已接入 {data.targets.length} 个平台（
          {data.targets.filter((t) => t.detected).length} 个已检测）
        </span>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setAddOpen(true)}
        >
          添加平台适配器
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {data.targets.map((target) => {
          const statusEntry = syncByTarget.get(target.id)
          const supportedKinds = capabilityKinds(target)
          const managedKinds: ResourceKind[] = supportedKinds.filter(
            (kind) => kind !== 'instructions',
          )
          const targetResources = data.resources.filter((resource) =>
            managedKinds.includes(resource.kind),
          )
          const protectedKeys = new Set(
            (statusEntry?.protected ?? []).map((item) => item.key),
          )
          const isProtectedKey = (key: string) =>
            protectedKeys.has(key) ||
            Boolean(
              statusEntry?.details?.[key]?.componentIssues?.some(
                (issue) => issue.reason === '保留现有安装',
              ),
            ) ||
            Boolean(statusEntry?.errors?.[key]?.includes('保留原版'))
          const statuses = targetResources.map((resource) => ({
            key: resourceKey(resource),
            status: statusEntry?.statuses[resourceKey(resource)],
          }))
          const pendingCount = statuses.filter(({ status }) =>
            isPendingStatus(status),
          ).length
          const extrasCount = (statusEntry?.extras ?? []).filter((item) =>
            managedKinds.includes(item.kind),
          ).length
          const hasHardError =
            Boolean(statusEntry?.error) ||
            statuses.some(
              ({ key, status }) => status === 'error' && !isProtectedKey(key),
            )
          const protectedCount = statuses.filter(
            ({ key, status }) => status === 'error' && isProtectedKey(key),
          ).length
          const targetCleanupCount = cleanupCountByTarget.get(target.id) ?? 0
          const needsAction = pendingCount + extrasCount > 0

          return (
            <div
              key={target.id}
              className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] p-4 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid place-items-center size-9 rounded-lg bg-[var(--aw-subtle)] text-[var(--aw-text)] text-base shrink-0">
                    <DesktopOutlined />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                        {target.name}
                      </span>
                      <Tag
                        variant="filled"
                        color={target.builtin ? 'blue' : 'purple'}
                        className="m-0! text-[11px]"
                      >
                        {target.builtin ? '内置' : '外部'}
                      </Tag>
                      <Tag
                        variant="filled"
                        color={target.detected ? 'green' : 'default'}
                        className="m-0! text-[11px]"
                      >
                        {target.detected ? '已检测' : '未安装'}
                      </Tag>
                      {target.pluginSupport && (
                        <Tag
                          variant="filled"
                          color={
                            PLUGIN_SUPPORT_META[target.pluginSupport].color
                          }
                          className="m-0! text-[11px]"
                        >
                          {PLUGIN_SUPPORT_META[target.pluginSupport].label}
                        </Tag>
                      )}
                      {targetCleanupCount > 0 && (
                        <Tag
                          variant="filled"
                          color="orange"
                          className="m-0! text-[11px] cursor-pointer"
                          onClick={openCleanupModal}
                        >
                          待清理 {targetCleanupCount}
                        </Tag>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                      {supportedKinds.map((kind) => (
                        <span
                          key={kind}
                          className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)]"
                        >
                          {KIND_LABELS[kind]}
                        </span>
                      ))}
                      {target.usesSharedSkills && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)]">
                          共享技能池
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                {target.detected && onOpenDetail && (
                  <Button
                    size="small"
                    type="text"
                    icon={<RightOutlined />}
                    iconPlacement="end"
                    onClick={() => onOpenDetail(target.id)}
                  >
                    详情
                  </Button>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-t-solid border-t-[var(--aw-divider)]">
                <span className="text-xs text-[var(--aw-text-muted)] truncate">
                  {!target.detected
                    ? '本机未检测到该平台'
                    : hasHardError
                      ? '部分资源无法分发（点击详情查看）'
                      : needsAction || protectedCount > 0
                        ? [
                            pendingCount > 0 ? `${pendingCount} 项待同步` : '',
                            extrasCount > 0 ? `${extrasCount} 项多余` : '',
                            protectedCount > 0
                              ? `${protectedCount} 项需确认覆盖`
                              : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : targetResources.length > 0
                          ? '已与中央仓库同步'
                          : '暂无可同步资源'}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!target.builtin && (
                    <Popconfirm
                      title={`移除平台适配器 ${target.name}？`}
                      okText="移除"
                      cancelText="取消"
                      onConfirm={() => void handleRemove(target)}
                    >
                      <Button
                        size="small"
                        danger
                        type="text"
                        icon={<DeleteOutlined />}
                        loading={removingId === target.id}
                      >
                        移除
                      </Button>
                    </Popconfirm>
                  )}
                  <Button
                    size="small"
                    type={needsAction ? 'primary' : 'default'}
                    icon={<SendOutlined />}
                    disabled={
                      !target.detected ||
                      !managedKinds.length ||
                      (targetResources.length === 0 && extrasCount === 0)
                    }
                    onClick={() =>
                      onPreviewSync({
                        targetId: target.id,
                        kinds: managedKinds,
                        mode: 'reconcile',
                      })
                    }
                  >
                    同步全部
                  </Button>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      <AddNpmPluginModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onInstalled={onChanged}
      />

      <PluginCleanupModal
        open={cleanupOpen}
        preview={cleanupPreview}
        onClose={() => setCleanupOpen(false)}
        onCleaned={async () => {
          await loadCleanup()
          await onChanged()
        }}
      />
    </div>
  )
}
