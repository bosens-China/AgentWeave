import { useState } from 'react'
import { Button, Checkbox, Empty, Input, Select, Tooltip } from 'antd'
import { PlusOutlined, SearchOutlined, SendOutlined } from '@ant-design/icons'
import type {
  Overview,
  Resource,
  ResourceKind,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { PageFailure } from '../../components/shared'
import { resourceKey } from '../../lib/api'
import { resourceKinds } from '../../lib/resource-kinds'
import type { SyncRequest } from '../sync/sync-shared'
import { BundleDialog } from './bundle-dialog'
import { ResourceJsonDialog } from '../resources/resource-json-dialog'
import { CentralResourceRow } from './central-resource-row'
import { useCentralResources, type AccessFilter } from './use-central-resources'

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
  const {
    detectedTargets,
    supportedTargets,
    syncByTarget,
    sourceByKey,
    kindResources,
    visible,
  } = useCentralResources({
    kind,
    data,
    syncStatuses,
    query,
    platformFilter,
    accessFilter,
  })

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
          {visible.map((resource, index) => (
            <CentralResourceRow
              key={resourceKey(resource)}
              {...{
                resource,
                index,
                data,
                sourceByKey,
                activeSelected,
                supportedTargets,
                syncByTarget,
                selectMode,
                toggleKey,
                onOpen,
                detectedTargets,
                syncChecking,
                syncStatuses,
                onPreviewResource,
              }}
            />
          ))}
        </div>
      )}
    </div>
  )
}
