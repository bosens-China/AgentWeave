import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Empty, Table, Tag, Tooltip } from 'antd'
import type { TableProps } from 'antd'
import { EyeOutlined } from '@ant-design/icons'
import type { ResourceKind, Scan, Scope, Selection } from '@agentweave/protocol'
import {
  candidateLabels,
  formatUpdatedAt,
  isInRepository,
  isRowCheckboxDisabled,
  mergedTableSelections,
  toggleMergedRowSelection,
  type ConflictGroupRow,
  type FlatImportRow,
  type MergedCandidateRow,
} from './import-selection'
import { CandidateStatusTags } from './local-import-status'

const PLUGIN_FORMAT_LABELS: Record<string, string> = {
  portable: '标准格式',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
}

export function LocalImportList({
  scan,
  loading,
  kind,
  rows,
  visibleCandidateRows,
  labels,
  chosen,
  setChosen,
  active,
  disabled,
  onOpen,
  onRestore,
}: {
  scan: Scan
  loading: boolean
  kind: ResourceKind
  rows: FlatImportRow[]
  visibleCandidateRows: MergedCandidateRow[]
  labels: Map<string, ReturnType<typeof candidateLabels>>
  chosen: Selection[]
  setChosen: (selection: Selection[]) => void
  active: string
  disabled: boolean
  onOpen: (id: string, kind: ResourceKind) => void
  onRestore: (scope: Scope) => void
}) {
  const names = new Map(scan.targets.map(({ id, name }) => [id, name]))
  const selected = new Set(chosen.map(({ id }) => id))
  const containerRef = useRef<HTMLDivElement>(null)
  const [tableBodyHeight, setTableBodyHeight] = useState<number>()
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(
    () => new Set(),
  )

  const groupKeys = rows
    .filter((row): row is ConflictGroupRow => row.type === 'conflict-group')
    .map((row) => row.key)
  const expandedRowKeys = groupKeys.filter((key) => !collapsedKeys.has(key))

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const headerHeight =
        el.querySelector('.ant-table-thead')?.getBoundingClientRect().height ||
        47
      const next = Math.max(180, Math.floor(el.clientHeight - headerHeight))
      setTableBodyHeight((prev) => (prev === next ? prev : next))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [rows.length, expandedRowKeys.length])

  const allBulk = mergedTableSelections(
    visibleCandidateRows,
    scan.candidates,
    chosen,
  )
  const selectedRowKeys = visibleCandidateRows
    .filter(
      (row) =>
        !isRowCheckboxDisabled(row.item) &&
        row.memberIds.some((id) => selected.has(id)),
    )
    .map((row) => row.key)

  const columns: TableProps<FlatImportRow>['columns'] = [
    {
      title: '资源',
      render: (_, row) => {
        if (row.type === 'conflict-group') {
          return (
            <div className="min-w-0 wrap-anywhere">
              <div className="font-medium">{row.name}</div>
              <div className="text-xs text-muted mt-0.5">{row.smartHint}</div>
            </div>
          )
        }
        if (row.type === 'removed') {
          return (
            <div className="min-w-0 wrap-anywhere">
              <span className="font-medium">{row.item.name}</span>
            </div>
          )
        }
        const name =
          row.type === 'candidate'
            ? row.isChild
              ? `${row.platforms.map((id) => names.get(id) ?? id).join('、')} 版本`
              : row.item.resource.name
            : (row.item.name ?? row.item.reason)
        const description = row.item.description
        return (
          <div className="min-w-0 wrap-anywhere">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className={
                  row.type === 'candidate' && row.isChild
                    ? 'text-sm font-medium'
                    : 'font-medium'
                }
              >
                {name}
              </span>
              {row.type === 'candidate' &&
                row.item.resource.kind === 'plugin' &&
                row.item.resource.format && (
                  <Tag
                    variant="filled"
                    color={
                      row.item.resource.format === 'portable'
                        ? 'blue'
                        : 'default'
                    }
                    className="text-xs m-0!"
                  >
                    {PLUGIN_FORMAT_LABELS[row.item.resource.format] ??
                      row.item.resource.format}
                  </Tag>
                )}
            </div>
            {row.type === 'candidate' && row.paths.length > 0 && (
              <div className="text-xs text-muted wrap-anywhere">
                <span>{row.paths[0]}</span>
                {row.paths.length > 1 && (
                  <Tooltip
                    title={
                      <div className="space-y-0.5">
                        {row.paths.map((path) => (
                          <div key={path}>{path}</div>
                        ))}
                      </div>
                    }
                  >
                    <span className="ml-1.5 underline decoration-dotted cursor-help">
                      等 {row.paths.length} 处
                    </span>
                  </Tooltip>
                )}
              </div>
            )}
            {description && !(row.type === 'candidate' && row.isChild) && (
              <div
                className="text-xs text-muted mt-0.5 line-clamp-2"
                title={description}
              >
                {description}
              </div>
            )}
          </div>
        )
      },
    },
    {
      title: '平台',
      width: 220,
      render: (_, row) => (
        <div className="flex flex-wrap gap-1">
          {row.platforms.map((platformId) => (
            <Tag key={platformId} variant="filled" className="text-xs m-0!">
              {names.get(platformId) ?? platformId}
            </Tag>
          ))}
        </div>
      ),
    },
    {
      title: '状态',
      width: 240,
      render: (_, row) => {
        if (row.type === 'conflict-group') {
          const picked = row.children.find((child) =>
            child.memberIds.some((id) => selected.has(id)),
          )
          const pickedPlatforms = picked?.platforms
            .map((id) => names.get(id) ?? id)
            .join('、')
          return (
            <div className="flex flex-wrap gap-1">
              <Tooltip title={row.smartHint}>
                <Tag variant="filled" color="gold" tabIndex={0}>
                  存在多版本（{row.children.length}）
                </Tag>
              </Tooltip>
              {pickedPlatforms && (
                <Tag variant="filled" color="green">
                  已选 {pickedPlatforms}
                </Tag>
              )}
            </div>
          )
        }
        if (row.type === 'candidate')
          return (
            <CandidateStatusTags
              candidate={row.item}
              label={labels.get(row.item.id)}
              names={names}
              versionHint={row.versionHint}
              isChild={row.isChild}
            />
          )
        if (row.type === 'removed') return <Tag>已移除</Tag>
        return (
          <Tooltip trigger={['hover', 'focus']} title={row.item.reason}>
            <Tag color="warning" tabIndex={0}>
              需处理
            </Tag>
          </Tooltip>
        )
      },
    },
    ...(kind === 'skill' || kind === 'plugin'
      ? [
          {
            title: '版本',
            width: 128,
            render: (_: unknown, row: FlatImportRow) => {
              if (row.type === 'conflict-group') {
                return <span className="text-xs text-muted">多版本</span>
              }
              const version =
                row.type === 'candidate' ? row.item.version : undefined
              if (!version) return <span className="text-xs text-muted">—</span>
              const display = /^[vV]/.test(version) ? version : `v${version}`
              return (
                <Tooltip title={display}>
                  <Tag
                    variant="filled"
                    className="text-xs m-0! max-w-full truncate align-middle"
                  >
                    {display}
                  </Tag>
                </Tooltip>
              )
            },
          },
          {
            title: '作者',
            width: 128,
            render: (_: unknown, row: FlatImportRow) => {
              const author =
                row.type === 'candidate' ? row.item.author : undefined
              return author ? (
                <span className="text-xs text-muted wrap-anywhere">
                  {author}
                </span>
              ) : (
                <span className="text-xs text-muted">—</span>
              )
            },
          },
        ]
      : []),
    ...(kind === 'skill'
      ? [
          {
            title: '更新时间',
            width: 148,
            render: (_: unknown, row: FlatImportRow) =>
              row.type === 'candidate' ? (
                <span className="text-xs text-muted whitespace-nowrap">
                  {formatUpdatedAt(row.item.updatedAt)}
                </span>
              ) : null,
          },
        ]
      : []),
    {
      title: '操作',
      width: 88,
      align: 'right',
      render: (_, row) => {
        if (row.type === 'conflict-group') return null
        if (row.type === 'removed') {
          const { key, targetId: itemTargetId, kind: itemKind } = row.item
          return (
            key && (
              <Button
                type="link"
                size="small"
                disabled={disabled}
                onClick={() =>
                  onRestore({
                    targetId: itemTargetId,
                    kinds: [itemKind],
                    keys: [key],
                  })
                }
              >
                恢复
              </Button>
            )
          )
        }
        if (
          row.type === 'candidate' ||
          (row.type === 'issue' && row.item.editable)
        )
          return (
            <Button
              type="link"
              size="small"
              icon={<EyeOutlined />}
              disabled={disabled}
              onClick={() => onOpen(row.item.id, kind)}
            >
              审阅
            </Button>
          )
        return null
      },
    },
  ]

  return (
    <div ref={containerRef} className="flex-1 min-h-0 overflow-hidden">
      <Table<FlatImportRow>
        className="min-w-0"
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
        expandable={{
          expandedRowKeys,
          onExpand: (expanded, record) => {
            setCollapsedKeys((prev) => {
              const next = new Set(prev)
              if (expanded) next.delete(record.key)
              else next.add(record.key)
              return next
            })
          },
        }}
        scroll={{
          x: kind === 'skill' ? 1120 : kind === 'plugin' ? 980 : 720,
          y: rows.length > 0 ? tableBodyHeight : undefined,
        }}
        rowClassName={(row) => {
          if (
            row.key === active ||
            (row.type === 'candidate' && row.memberIds.includes(active))
          )
            return 'import-row-active'
          if (row.type === 'candidate') {
            if (isInRepository(row.item)) return 'import-row-in-repo'
            if (row.item.conflictWithRepository) return 'import-row-conflict'
          }
          return ''
        }}
        rowSelection={{
          columnWidth: 48,
          checkStrictly: true,
          selectedRowKeys,
          columnTitle: (
            <Tooltip title="全选当前列表可安全导入的资源（不含已在仓库、冲突项及插件内资源）">
              <Checkbox
                aria-label="全选当前列表可导入的资源"
                disabled={disabled || !allBulk.canToggle}
                checked={allBulk.complete}
                indeterminate={allBulk.selected > 0 && !allBulk.complete}
                onChange={() => setChosen(allBulk.next)}
              />
            </Tooltip>
          ),
          getCheckboxProps: (row) => {
            if (row.type !== 'candidate') return { disabled: true }
            const locked = isRowCheckboxDisabled(row.item)
            return {
              disabled: disabled || locked,
              'aria-label': `选择 ${row.item.resource.name}`,
            }
          },
          renderCell: (_checked, row, _index, originNode) => {
            if (row.type !== 'candidate') return null
            if (isInRepository(row.item)) {
              return (
                <Tooltip title="中央仓库已有相同版本，无需重复导入">
                  <span>{originNode}</span>
                </Tooltip>
              )
            }
            if (row.item.conflictWithRepository) {
              return (
                <Tooltip title="与中央仓库存在差异，不支持直接勾选；请点击「审阅」查看差异并决定是否覆盖">
                  <span>{originNode}</span>
                </Tooltip>
              )
            }
            return originNode
          },
          onSelect: (row, checked) => {
            if (row.type !== 'candidate' || isRowCheckboxDisabled(row.item))
              return
            setChosen(
              toggleMergedRowSelection(row, scan.candidates, chosen, checked),
            )
          },
          onSelectMultiple: (checked, _selectedRows, changeableRows) => {
            let next = chosen
            for (const row of changeableRows) {
              if (row.type !== 'candidate' || isRowCheckboxDisabled(row.item))
                continue
              next = toggleMergedRowSelection(
                row,
                scan.candidates,
                next,
                checked,
              )
            }
            setChosen(next)
          },
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              className="py-10"
              description={
                !scan.targets.length
                  ? '未检测到已安装的 Agent'
                  : '当前筛选条件下暂无资源'
              }
            />
          ),
        }}
      />
    </div>
  )
}
