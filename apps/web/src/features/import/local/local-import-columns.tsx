import { Button, Tag, Tooltip } from 'antd'
import type { TableProps } from 'antd'
import { EyeOutlined } from '@ant-design/icons'
import type { ResourceKind, Scope } from '@agentweave/protocol'
import {
  candidateLabels,
  formatUpdatedAt,
  type FlatImportRow,
} from '../selection/import-selection'
import { CandidateStatusTags } from './local-import-status'

const PLUGIN_FORMAT_LABELS: Record<string, string> = {
  portable: '标准格式',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
}

export function localImportColumns({
  names,
  selected,
  kind,
  labels,
  disabled,
  onOpen,
  onRestore,
}: {
  names: Map<string, string>
  selected: Set<string>
  kind: ResourceKind
  labels: Map<string, ReturnType<typeof candidateLabels>>
  disabled: boolean
  onOpen: (id: string, kind: ResourceKind) => void
  onRestore: (scope: Scope) => void
}): TableProps<FlatImportRow>['columns'] {
  return [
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
}
