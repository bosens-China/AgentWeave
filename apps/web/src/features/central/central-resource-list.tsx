import { useMemo, useState } from 'react'
import { Button, Checkbox, Empty, Input, Select, Tag, Tooltip } from 'antd'
import {
  GithubOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
  SendOutlined,
} from '@ant-design/icons'
import type {
  GithubSource,
  Overview,
  Resource,
  ResourceKind,
  ResourceTargetStatus,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { KindIcon, PageFailure } from '../../components/shared'
import { resourceKey, sourceLabel } from '../../lib/api'
import { resourceKinds } from '../../lib/resource-kinds'
import { formatUpdatedAt } from '../import/import-selection'
import type { SyncRequest } from '../sync/sync-shared'
import { BundleDialog } from './bundle-dialog'
import { ResourceJsonDialog } from '../resources/resource-json-dialog'
import { PlatformDots } from './platform-dots'

type AccessFilter = 'all' | 'unlinked' | 'missing' | 'outdated' | 'synced'

function matchesAccess(
  status: ResourceTargetStatus | undefined,
  filter: AccessFilter,
) {
  if (filter === 'all') return true
  if (!status) return false
  if (filter === 'unlinked')
    return status === 'missing' || status === 'outdated' || status === 'error'
  return status === filter
}

function updatedAtMs(value?: string) {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

export function CentralResourceList({
  kind,
  data,
  syncStatuses,
  syncChecking,
  syncError,
  onCheckSync,
  onOpen,
  onPreviewSync,
  onPreviewResource,
  onGoLocal,
}: {
  kind: ResourceKind
  data: Overview
  syncStatuses: TargetSyncStatus[]
  syncChecking: boolean
  syncError: string
  onCheckSync: () => void
  onOpen: (resource: Resource | null, kind?: ResourceKind) => void
  onPreviewSync: (scope: SyncRequest) => void
  onPreviewResource: (
    resource: Resource,
    plugin?: Resource,
    preselectTargetIds?: string[],
  ) => void
  onGoLocal: () => void
}) {
  const [dialog, setDialog] = useState<'bundle' | 'json' | null>(null)
  const [query, setQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [accessFilter, setAccessFilter] = useState<AccessFilter>('all')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])

  const kindInfo = resourceKinds[kind]
  const detectedTargets = useMemo(
    () => data.targets.filter((t) => t.detected),
    [data.targets],
  )
  const supportedTargets = useMemo(
    () =>
      detectedTargets.filter((t) =>
        (t.deliveryKinds ?? t.kinds).includes(kind),
      ),
    [detectedTargets, kind],
  )
  const syncByTarget = useMemo(
    () => new Map(syncStatuses.map((item) => [item.targetId, item])),
    [syncStatuses],
  )
  const sourceByKey = useMemo(() => {
    const map = new Map<string, GithubSource>()
    for (const source of data.sources)
      for (const key of source.keys) if (!map.has(key)) map.set(key, source)
    return map
  }, [data.sources])

  const kindResources = useMemo(
    () => data.resources.filter((resource) => resource.kind === kind),
    [data.resources, kind],
  )

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return kindResources
      .filter((resource) => {
        const key = resourceKey(resource)
        if (platformFilter !== 'all') {
          const st = syncByTarget.get(platformFilter)?.statuses[key]
          if (!matchesAccess(st, accessFilter)) return false
        } else if (accessFilter !== 'all' && supportedTargets.length) {
          const statuses = supportedTargets.map(
            (target) => syncByTarget.get(target.id)?.statuses[key],
          )
          if (accessFilter === 'synced') {
            if (!statuses.every((s) => s === 'synced')) return false
          } else if (!statuses.some((s) => matchesAccess(s, accessFilter))) {
            return false
          }
        }
        if (!keyword) return true
        const meta = data.resourceMeta[key]
        return [
          resource.name,
          resource.id,
          meta?.description,
          meta?.author,
          meta?.version,
          meta?.mcpEndpoint,
          ...(resource.tags ?? []),
        ].some((value) => value?.toLowerCase().includes(keyword))
      })
      .sort((a, b) => {
        const timeDiff =
          updatedAtMs(data.resourceUpdatedAt?.[resourceKey(b)]) -
          updatedAtMs(data.resourceUpdatedAt?.[resourceKey(a)])
        return timeDiff !== 0 ? timeDiff : a.name.localeCompare(b.name)
      })
  }, [
    kindResources,
    query,
    platformFilter,
    accessFilter,
    supportedTargets,
    syncByTarget,
    data.resourceMeta,
    data.resourceUpdatedAt,
  ])

  const hasFilters =
    Boolean(query.trim()) || platformFilter !== 'all' || accessFilter !== 'all'

  const visibleKeySet = new Set(visible.map(resourceKey))
  const activeSelected = selectedKeys.filter((key) => visibleKeySet.has(key))

  function toggleKey(key: string) {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    )
  }

  function exitSelectMode() {
    setSelectMode(false)
    setSelectedKeys([])
  }

  return (
    <div className="w-full flex flex-col gap-4">
      {syncError && (
        <PageFailure
          title="无法检查各平台同步状态"
          error={syncError}
          onRetry={onCheckSync}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            prefix={<SearchOutlined className="text-[var(--aw-text-muted)]" />}
            placeholder={`查找 ${kindInfo.label}…`}
            aria-label={`查找 ${kindInfo.label}`}
            className="w-60 "
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
          />
          {supportedTargets.length > 0 && (
            <>
              <Select<string>
                aria-label="按平台筛选"
                className="w-36"
                value={platformFilter}
                options={[
                  { label: '全部平台', value: 'all' },
                  ...supportedTargets.map((target) => ({
                    label: target.name,
                    value: target.id,
                  })),
                ]}
                onChange={(value) => {
                  setPlatformFilter(value)
                  if (value !== 'all' && accessFilter === 'all')
                    setAccessFilter('unlinked')
                  if (value === 'all') setAccessFilter('all')
                }}
                popupMatchSelectWidth={false}
              />
              <Select<AccessFilter>
                aria-label="按接入状态筛选"
                className="w-40"
                value={accessFilter}
                options={[
                  { label: '全部状态', value: 'all' },
                  { label: '未接入（含差异）', value: 'unlinked' },
                  { label: '未安装', value: 'missing' },
                  { label: '有差异', value: 'outdated' },
                  { label: '已接入（已同步）', value: 'synced' },
                ]}
                onChange={setAccessFilter}
                popupMatchSelectWidth={false}
              />
            </>
          )}
          {hasFilters && (
            <Button
              type="text"
              onClick={() => {
                setQuery('')
                setPlatformFilter('all')
                setAccessFilter('all')
              }}
            >
              重置
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setDialog('json')}>导入资源 JSON</Button>
          <Button onClick={() => setDialog('bundle')}>分发 npm 包</Button>
          {dialog === 'bundle' && (
            <BundleDialog
              targets={detectedTargets}
              onClose={() => setDialog(null)}
            />
          )}
          {dialog === 'json' && (
            <ResourceJsonDialog onClose={() => setDialog(null)} />
          )}
          {visible.length > 0 && (
            <Button
              type={selectMode ? 'primary' : 'default'}
              onClick={() =>
                selectMode ? exitSelectMode() : setSelectMode(true)
              }
            >
              {selectMode ? '完成选择' : '批量选择'}
            </Button>
          )}
          {kindResources.length > 0 && detectedTargets.length > 0 && (
            <Tooltip title="对齐缺失项、覆盖差异，并清理目标中不在中央仓库的多余项（平台内置项受保护）">
              <Button
                icon={<SendOutlined />}
                onClick={() =>
                  onPreviewSync({ kinds: [kind], mode: 'reconcile', all: true })
                }
              >
                分发全部
              </Button>
            </Tooltip>
          )}
          {kind !== 'plugin' && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => onOpen(null, kind)}
            >
              新建 {kindInfo.name}
            </Button>
          )}
        </div>
      </div>

      {selectMode && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)]">
          <div className="flex items-center gap-3 text-sm">
            <Checkbox
              checked={
                visible.length > 0 && activeSelected.length === visible.length
              }
              indeterminate={
                activeSelected.length > 0 &&
                activeSelected.length < visible.length
              }
              onChange={(event) =>
                setSelectedKeys(
                  event.target.checked ? visible.map(resourceKey) : [],
                )
              }
            >
              全选当前（{visible.length}）
            </Checkbox>
            <span className="text-xs text-[var(--aw-text-muted)]">
              已选 {activeSelected.length} 项
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button onClick={exitSelectMode}>取消</Button>
            <Button
              type="primary"
              icon={<SendOutlined />}
              disabled={!activeSelected.length}
              onClick={() =>
                onPreviewSync({
                  kinds: [kind],
                  mode: 'selected',
                  keys: activeSelected,
                })
              }
            >
              分发已选（{activeSelected.length}）
            </Button>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-14 px-6">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              hasFilters
                ? '没有符合当前筛选条件的资源'
                : `中央仓库暂无 ${kindInfo.label}`
            }
          >
            {!hasFilters && kind === 'plugin' && (
              <Button type="primary" onClick={onGoLocal}>
                前往本机发现导入
              </Button>
            )}
          </Empty>
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] max-h-[calc(100vh-176px)] overflow-y-auto">
          {visible.map((resource, index) => {
            const key = resourceKey(resource)
            const meta = data.resourceMeta[key]
            const updatedAt = data.resourceUpdatedAt?.[key]
            const source = sourceByKey.get(key)
            const checked = activeSelected.includes(key)
            const pluginProviders = [
              ...new Set(
                supportedTargets.flatMap(
                  (target) =>
                    syncByTarget.get(target.id)?.providedByPlugin?.[key] ?? [],
                ),
              ),
            ]
            const pluginConflicts = [
              ...new Set(
                supportedTargets.flatMap(
                  (target) =>
                    syncByTarget.get(target.id)?.pluginConflicts?.[key] ?? [],
                ),
              ),
            ]
            const subtitleParts = [
              meta?.description ||
                (resource.name !== resource.id ? resource.id : ''),
              meta?.author,
              resource.components?.length
                ? `${resource.components.length} 项组件`
                : '',
              meta?.mcpEndpoint,
            ].filter(Boolean)

            return (
              <div
                key={key}
                onClick={() => (selectMode ? toggleKey(key) : onOpen(resource))}
                className={`flex flex-col lg:flex-row lg:items-center justify-between gap-2 lg:gap-4 px-4 py-3.5 cursor-pointer transition-colors hover:bg-[var(--aw-surface-hover)] ${
                  index > 0
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  {selectMode && (
                    <Checkbox
                      checked={checked}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleKey(key)}
                    />
                  )}
                  <KindIcon kind={resource.kind} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-medium text-[14px] text-[var(--aw-text)] truncate">
                        {resource.name}
                      </span>
                      {meta?.version && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)] font-mono shrink-0">
                          {/^[vV]/.test(meta.version)
                            ? meta.version
                            : `v${meta.version}`}
                        </span>
                      )}
                      {meta?.mcpTransport && (
                        <span className="px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)] shrink-0">
                          {meta.mcpTransport}
                        </span>
                      )}
                      {pluginConflicts.length > 0 ? (
                        <Tooltip
                          title={`与插件 ${pluginConflicts.join('、')} 版本不同，分发时默认保留现状`}
                        >
                          <Tag
                            variant="filled"
                            color="gold"
                            className="m-0! text-[11px] shrink-0"
                            tabIndex={0}
                          >
                            插件冲突
                          </Tag>
                        </Tooltip>
                      ) : (
                        pluginProviders.length > 0 && (
                          <Tooltip
                            title={`由插件 ${pluginProviders.join('、')} 提供，无需独立分发`}
                          >
                            <Tag
                              variant="filled"
                              color="cyan"
                              className="m-0! text-[11px] shrink-0"
                              tabIndex={0}
                            >
                              插件提供
                            </Tag>
                          </Tooltip>
                        )
                      )}
                      {source && (
                        <Tooltip title={source.url}>
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--aw-subtle)] text-[11px] text-[var(--aw-text-muted)] shrink-0">
                            <GithubOutlined />
                            <span className="max-w-28 truncate">
                              {sourceLabel(source)}
                            </span>
                          </span>
                        </Tooltip>
                      )}
                    </div>
                    {subtitleParts.length > 0 && (
                      <div
                        className="text-xs text-[var(--aw-text-muted)] mt-0.5 truncate"
                        title={subtitleParts.join(' · ')}
                      >
                        {subtitleParts.join(' · ')}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:gap-4">
                  {updatedAt && (
                    <span className="text-xs text-[var(--aw-text-muted)] tabular-nums whitespace-nowrap">
                      {formatUpdatedAt(updatedAt)}
                    </span>
                  )}
                  <PlatformDots
                    resource={resource}
                    targets={detectedTargets}
                    syncByTarget={syncByTarget}
                    syncChecking={syncChecking}
                    hasSyncStatuses={syncStatuses.length > 0}
                    onPickTarget={(targetId) =>
                      onPreviewResource(
                        resource,
                        undefined,
                        targetId ? [targetId] : undefined,
                      )
                    }
                  />
                  {!selectMode && (
                    <RightOutlined className="text-xs text-[var(--aw-text-muted)] opacity-60" />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
