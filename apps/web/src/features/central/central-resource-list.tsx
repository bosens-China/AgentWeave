import { useState } from 'react'
import { Button, Checkbox, Empty, Input, Segmented, Tooltip } from 'antd'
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
import { CentralResourceRow } from './central-resource-row'
import { useCentralResources } from './use-central-resources'

const KIND_TABS: Array<{ value: ResourceKind; label: string }> = [
  { value: 'skill', label: 'Skills' },
  { value: 'mcp', label: 'MCP' },
]

export function CentralResourceList({
  kind,
  onKindChange,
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
  onKindChange: (kind: ResourceKind) => void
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
  const [query, setQuery] = useState('')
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
    platformFilter: 'all',
    accessFilter: 'all',
  })

  const kindCounts = new Map<ResourceKind, number>()
  for (const r of data.resources) {
    kindCounts.set(r.kind, (kindCounts.get(r.kind) ?? 0) + 1)
  }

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
        <div className="flex flex-wrap items-center gap-3">
          {kind !== 'plugin' && (
            <Segmented<ResourceKind>
              value={kind}
              onChange={(next) => {
                setQuery('')
                exitSelectMode()
                onKindChange(next)
              }}
              options={KIND_TABS.map(({ value, label }) => {
                const count = kindCounts.get(value) ?? 0
                return {
                  value,
                  label: count > 0 ? `${label} (${count})` : label,
                }
              })}
            />
          )}
          <Input
            prefix={<SearchOutlined className="text-[var(--aw-text-muted)]" />}
            placeholder={
              kind === 'plugin' ? '搜索插件…' : `搜索 ${kindInfo.label}…`
            }
            aria-label={
              kind === 'plugin' ? '搜索插件' : `搜索 ${kindInfo.label}`
            }
            className="w-56"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            allowClear
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {visible.length > 0 && (
            <Button
              type={selectMode ? 'primary' : 'default'}
              onClick={() =>
                selectMode ? exitSelectMode() : setSelectMode(true)
              }
            >
              {selectMode ? '完成选择' : '多选分发'}
            </Button>
          )}
          {kindResources.length > 0 && detectedTargets.length > 0 && (
            <Tooltip
              title={
                kind === 'plugin'
                  ? '将当前全部插件同步到已检测平台'
                  : `将当前全部 ${kindInfo.label} 同步到已检测平台`
              }
            >
              <Button
                icon={<SendOutlined />}
                onClick={() =>
                  onPreviewSync({ kinds: [kind], mode: 'reconcile', all: true })
                }
              >
                全部同步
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
              query.trim() ? '没有匹配的资源' : `中央仓库暂无 ${kindInfo.label}`
            }
          >
            {!query.trim() && (
              <div className="flex items-center justify-center gap-2">
                <Button type="primary" onClick={onGoLocal}>
                  去发现与导入
                </Button>
                {kind !== 'plugin' && (
                  <Button onClick={() => onOpen(null, kind)}>
                    新建 {kindInfo.name}
                  </Button>
                )}
              </div>
            )}
          </Empty>
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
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
