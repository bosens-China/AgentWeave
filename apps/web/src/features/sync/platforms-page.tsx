import { useCallback, useEffect, useState } from 'react'
import { isPendingStatus } from '@agentweave/protocol'
import type {
  NpmAdapterSearchItem,
  Overview,
  ResourceKind,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Spin,
  Tag,
} from 'antd'
import {
  CloudDownloadOutlined,
  DeleteOutlined,
  DesktopOutlined,
  PlusOutlined,
  SearchOutlined,
  SendOutlined,
} from '@ant-design/icons'
import { PageFailure } from '../../components/shared'
import { errorMessage, request, resourceKey } from '../../lib/api'
import type { SyncRequest } from './sync-shared'

const KIND_LABELS: Record<ResourceKind, string> = {
  plugin: '插件',
  skill: 'Skills',
  mcp: 'MCP',
  instructions: '全局规则',
}

function capabilityKinds(target: Target): ResourceKind[] {
  const all = target.deliveryKinds ?? target.kinds
  const order: ResourceKind[] = ['plugin', 'skill', 'mcp', 'instructions']
  return order.filter((k) => all.includes(k))
}

function AddNpmPluginModal({
  open,
  onClose,
  onInstalled,
}: {
  open: boolean
  onClose: () => void
  onInstalled: () => Promise<void>
}) {
  const { message } = App.useApp()
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<NpmAdapterSearchItem[]>([])
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [installingPkg, setInstallingPkg] = useState<string | null>(null)

  const search = useCallback(async (keyword: string) => {
    setLoading(true)
    setSearchError(null)
    try {
      const result = await request('search-npm-adapters', {
        query: keyword.trim(),
        source: 'all',
        sort: 'downloads',
        from: 0,
        size: 20,
      })
      setItems(result.items)
    } catch (error) {
      setSearchError(errorMessage(error))
      setItems([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return
      setLoading(true)
      setSearchError(null)
      request(
        'search-npm-adapters',
        { query: '', source: 'all', sort: 'downloads', from: 0, size: 20 },
        controller.signal,
      )
        .then((result) => {
          if (!controller.signal.aborted) setItems(result.items)
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            setSearchError(errorMessage(error))
            setItems([])
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open])

  async function installPackage(packageName: string) {
    const cleaned = packageName.trim()
    if (!cleaned) return
    setInstallingPkg(cleaned)
    try {
      const saved = await request('install-npm-adapter', {
        packageName: cleaned,
      })
      message.success(`已安装平台插件 ${saved.name}`)
      await onInstalled()
      await search(query)
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setInstallingPkg(null)
    }
  }

  const trimmedQuery = query.trim()
  const canDirectInstall =
    /^(@agentweave\/(?:adapter-|agentweave-adapter-)|agentweave-adapter-)[a-z0-9][a-z0-9._-]{0,63}$/.test(
      trimmedQuery,
    )

  return (
    <Modal
      open={open}
      title="添加平台插件（npm）"
      onCancel={onClose}
      footer={null}
      width={560}
      destroyOnHidden
    >
      <div className="flex flex-col gap-3 pt-1">
        <div className="flex gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onPressEnter={() => void search(query)}
            placeholder="搜索或输入 npm 包名（如 @agentweave/adapter-pi）"
            prefix={<SearchOutlined />}
            allowClear
          />
          <Button loading={loading} onClick={() => void search(query)}>
            搜索
          </Button>
          {canDirectInstall && (
            <Button
              type="primary"
              icon={<CloudDownloadOutlined />}
              loading={installingPkg === trimmedQuery}
              onClick={() => void installPackage(trimmedQuery)}
            >
              直接安装
            </Button>
          )}
        </div>

        {searchError && <Alert type="warning" showIcon title={searchError} />}

        {loading ? (
          <div className="py-10 flex justify-center">
            <Spin />
          </div>
        ) : items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="未找到匹配的 npm 平台插件"
          />
        ) : (
          <div className="flex flex-col gap-2 max-h-[360px] overflow-y-auto pr-0.5">
            {items.map((item) => {
              const isBuiltinPkg =
                item.source === 'official' ||
                item.name.startsWith('@agentweave/')
              return (
                <div
                  key={item.name}
                  className="flex items-center justify-between gap-3 rounded-lg border border-solid border-[var(--aw-border)] px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-medium font-mono text-[var(--aw-text)] truncate">
                        {item.name}
                      </span>
                      <Tag
                        variant="filled"
                        color={isBuiltinPkg ? 'blue' : 'purple'}
                        className="m-0! text-[11px]"
                      >
                        {isBuiltinPkg ? '内置' : '外部'}
                      </Tag>
                      <Tag className="m-0! text-[11px]">v{item.version}</Tag>
                      {item.installed && (
                        <Tag color="green" className="m-0! text-[11px]">
                          已安装
                        </Tag>
                      )}
                    </div>
                    {item.description && (
                      <div className="text-xs text-[var(--aw-text-muted)] truncate">
                        {item.description}
                      </div>
                    )}
                  </div>
                  <Button
                    size="small"
                    type={item.installed ? 'default' : 'primary'}
                    icon={<CloudDownloadOutlined />}
                    loading={installingPkg === item.name}
                    disabled={
                      installingPkg !== null && installingPkg !== item.name
                    }
                    onClick={() => void installPackage(item.name)}
                  >
                    {item.installed ? '更新' : '安装'}
                  </Button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function PlatformsPage({
  data,
  syncStatuses,
  syncError,
  onRetrySync,
  onPreviewSync,
  onChanged,
}: {
  data: Overview
  syncStatuses: TargetSyncStatus[]
  syncError: string
  onRetrySync: () => void
  onPreviewSync: (scope: SyncRequest) => void
  onChanged: () => Promise<void>
}) {
  const { message } = App.useApp()
  const [addOpen, setAddOpen] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const syncByTarget = new Map(
    syncStatuses.map((item) => [item.targetId, item]),
  )

  async function handleRemove(target: Target) {
    setRemovingId(target.id)
    try {
      await request('delete-adapter', { id: target.id })
      message.success(`已移除平台插件 ${target.name}`)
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
          添加平台插件
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {data.targets.map((target) => {
          const statusEntry = syncByTarget.get(target.id)
          const supportedKinds = capabilityKinds(target)
          const syncableKinds: ResourceKind[] = supportedKinds.filter(
            (k) => k !== 'instructions',
          )
          const targetResources = data.resources.filter((resource) =>
            syncableKinds.includes(resource.kind),
          )
          const statuses = targetResources.map(
            (resource) => statusEntry?.statuses[resourceKey(resource)],
          )
          const pendingCount = statuses.filter(isPendingStatus).length
          const hasError =
            Boolean(statusEntry?.error) || statuses.includes('error')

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
              </div>

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-t-solid border-t-[var(--aw-divider)]">
                <span className="text-xs text-[var(--aw-text-muted)] truncate">
                  {!target.detected
                    ? '本机未检测到该平台'
                    : hasError
                      ? '部分资源状态异常'
                      : pendingCount > 0
                        ? `${pendingCount} 项待同步`
                        : targetResources.length > 0
                          ? '已与中央仓库同步'
                          : '暂无可同步资源'}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!target.builtin && (
                    <Popconfirm
                      title={`移除平台插件 ${target.name}？`}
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
                    type={pendingCount > 0 ? 'primary' : 'default'}
                    icon={<SendOutlined />}
                    disabled={
                      !target.detected ||
                      !supportedKinds.length ||
                      data.resources.length === 0
                    }
                    onClick={() =>
                      onPreviewSync({
                        targetId: target.id,
                        kinds: supportedKinds,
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
    </div>
  )
}
