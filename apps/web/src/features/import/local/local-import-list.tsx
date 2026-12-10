import { useEffect, useRef, useState } from 'react'
import { Checkbox, Empty, Table, Tooltip } from 'antd'
import type { ResourceKind, Scan, Scope, Selection } from '@agentweave/protocol'
import {
  candidateLabels,
  isInRepository,
  isRowCheckboxDisabled,
  mergedTableSelections,
  toggleMergedRowSelection,
  type ConflictGroupRow,
  type FlatImportRow,
  type MergedCandidateRow,
} from '../selection/import-selection'
import { localImportColumns } from './local-import-columns'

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

  const columns = localImportColumns({
    names,
    selected,
    kind,
    labels,
    disabled,
    onOpen,
    onRestore,
  })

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
            if (
              row.item.conflictWithRepository &&
              isRowCheckboxDisabled(row.item)
            ) {
              return (
                <Tooltip title="与中央仓库存在核心差异，不支持直接勾选；请点击「审阅」查看差异并决定是否覆盖">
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
