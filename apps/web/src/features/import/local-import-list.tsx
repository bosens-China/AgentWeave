import { Button, Checkbox, Empty, Table, Tag, Tooltip } from 'antd'
import type { TableProps } from 'antd'
import { EyeOutlined } from '@ant-design/icons'
import type {
  ComparedCandidate,
  ResourceKind,
  Scan,
  Scope,
  Selection,
} from '@agentweave/protocol'
import {
  candidateLabels,
  formatUpdatedAt,
  isInRepository,
  tabSelections,
  toggleLocalSelection,
  type FlatImportRow,
} from './import-selection'
import { CandidateStatusTags } from './local-import-status'

export function LocalImportList({
  scan,
  loading,
  kind,
  targetId,
  rows,
  visibleCandidates,
  labels,
  hiddenDuplicateCount,
  onShowDuplicates,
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
  targetId: string | null
  rows: FlatImportRow[]
  visibleCandidates: ComparedCandidate[]
  labels: Map<string, ReturnType<typeof candidateLabels>>
  hiddenDuplicateCount: number
  onShowDuplicates: () => void
  chosen: Selection[]
  setChosen: (selection: Selection[]) => void
  active: string
  disabled: boolean
  onOpen: (id: string, kind: ResourceKind) => void
  onRestore: (scope: Scope) => void
}) {
  const names = new Map(scan.targets.map(({ id, name }) => [id, name]))
  const selected = new Set(chosen.map(({ id }) => id))

  const allBulk = tabSelections(visibleCandidates, scan.candidates, chosen)
  const selectedRowKeys = visibleCandidates
    .filter((item) => !isInRepository(item) && selected.has(item.id))
    .map(({ id }) => id)

  const columns: TableProps<FlatImportRow>['columns'] = [
    {
      title: '资源',
      render: (_, row) => {
        if (row.type === 'removed') {
          return (
            <div className="min-w-0 wrap-anywhere">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium">{row.item.name}</span>
                {!targetId && (
                  <Tag variant="filled" className="text-xs">
                    {names.get(row.item.targetId) ?? row.item.targetId}
                  </Tag>
                )}
              </div>
            </div>
          )
        }
        const name =
          row.type === 'candidate'
            ? row.item.resource.name
            : (row.item.name ?? row.item.reason)
        const description = row.item.description
        const platformName = names.get(row.item.targetId) ?? row.item.targetId
        return (
          <div className="min-w-0 wrap-anywhere">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-medium">{name}</span>
              {!targetId && (
                <Tag variant="filled" className="text-xs m-0!">
                  {platformName}
                </Tag>
              )}
            </div>
            {row.type === 'candidate' && row.item.physicalPath && (
              <div className="text-xs text-muted wrap-anywhere">
                {row.item.physicalPath} ·{' '}
                {(row.item.readers ?? [])
                  .map((id) => names.get(id) ?? id)
                  .join('、')}
              </div>
            )}
            {description && (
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
      title: '状态',
      width: 210,
      render: (_, row) => {
        if (row.type === 'candidate')
          return (
            <CandidateStatusTags
              candidate={row.item}
              label={labels.get(row.item.id)}
              names={names}
            />
          )
        if (row.type === 'removed') return <Tag>已移除</Tag>
        if (row.item.builtin) {
          return (
            <div className="flex flex-wrap gap-1">
              <Tooltip
                trigger={['hover', 'focus']}
                title="平台自带的内置资源，由平台维护且只读"
              >
                <Tag color="blue" tabIndex={0}>
                  内置
                </Tag>
              </Tooltip>
              <Tooltip
                trigger={['hover', 'focus']}
                title={`平台内置资源（只读，无需手动修改）：${row.item.reason}`}
              >
                <Tag variant="filled" color="default" tabIndex={0}>
                  格式不兼容
                </Tag>
              </Tooltip>
            </div>
          )
        }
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
            width: 136,
            render: (_: unknown, row: FlatImportRow) => {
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
            width: 132,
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
      width: 96,
      align: 'right',
      render: (_, row) => {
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
    <Table<FlatImportRow>
      className="min-w-0"
      size="middle"
      loading={loading}
      columns={columns}
      dataSource={rows}
      pagination={false}
      scroll={{
        x: kind === 'skill' ? 950 : kind === 'plugin' ? 810 : 540,
        y: 'clamp(240px, calc(100vh - 355px), 640px)',
      }}
      rowClassName={(row) => {
        if (row.key === active) return 'import-row-active'
        if (row.type === 'candidate') {
          if (isInRepository(row.item)) return 'import-row-in-repo'
          if (row.item.conflictWithRepository) return 'import-row-conflict'
        }
        return ''
      }}
      rowSelection={{
        columnWidth: 48,
        selectedRowKeys,
        columnTitle: (
          <Tooltip title="全选当前列表可安全导入的资源（不含已在仓库、冲突项及内置资源）">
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
          const inRepo = isInRepository(row.item)
          return {
            disabled: disabled || inRepo,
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
          return originNode
        },
        onSelect: (row, checked) => {
          if (row.type !== 'candidate' || isInRepository(row.item)) return
          setChosen(
            toggleLocalSelection(row.item, scan.candidates, chosen, checked),
          )
        },
        onSelectMultiple: (checked, _selectedRows, changeableRows) => {
          let next = chosen
          for (const row of changeableRows) {
            if (row.type !== 'candidate' || isInRepository(row.item)) continue
            next = toggleLocalSelection(
              row.item,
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
                : hiddenDuplicateCount > 0
                  ? `当前视图隐藏了 ${hiddenDuplicateCount} 项与其他平台内容一致的重复资源`
                  : '当前筛选条件下暂无资源'
            }
          >
            {hiddenDuplicateCount > 0 && (
              <Button size="small" onClick={onShowDuplicates}>
                显示 {hiddenDuplicateCount} 项重复资源
              </Button>
            )}
          </Empty>
        ),
      }}
    />
  )
}
