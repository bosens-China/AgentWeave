import { Button, Checkbox, Radio, Tag, Tooltip } from 'antd'
import {
  DownOutlined,
  FileTextOutlined,
  RightOutlined,
} from '@ant-design/icons'
import type { ComparedCandidate, ResourceKind } from '@agentweave/protocol'
import { KindIcon } from '../../../components/shared'
import { describeRepositoryConflict } from '../repository-conflict'
import { fileCountOf } from './local-candidate-utils'

const FORMAT_LABELS: Record<string, string> = {
  portable: '标准协议',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  pi: 'Pi',
}

export type CandidateGroup = {
  key: string
  kind: ResourceKind
  name: string
  variants: ComparedCandidate[]
}

function platformNames(
  candidate: ComparedCandidate,
  targetNames: Map<string, string>,
): string {
  const ids = candidate.readers?.length
    ? candidate.readers
    : [candidate.targetId]
  return ids.map((id) => targetNames.get(id) ?? id).join(' / ')
}

function summarizeVariant(candidate: ComparedCandidate): string | undefined {
  const parts: string[] = []
  const components = candidate.resource.components ?? []
  const skillCount = components.filter((c) => c.kind === 'skill').length
  const mcpCount = components.filter((c) => c.kind === 'mcp').length
  if (skillCount > 0) parts.push(`${skillCount} 项 Skills`)
  if (mcpCount > 0) parts.push(`${mcpCount} 项 MCP`)
  const files = fileCountOf(candidate)
  if (candidate.resource.kind === 'plugin' && files > 0) {
    parts.push(`${files} 个文件`)
  }
  return parts.length ? parts.join(' · ') : undefined
}

export function LocalCandidateGroups({
  kindGroups,
  activeVariantOf,
  checkedSet,
  expandedGroups,
  targetNames,
  toggleExpand,
  toggleGroup,
  selectVariant,
  onInspectSource,
}: {
  kindGroups: CandidateGroup[]
  activeVariantOf: (group: CandidateGroup) => ComparedCandidate
  checkedSet: Set<string>
  expandedGroups: Record<string, boolean>
  targetNames: Map<string, string>
  toggleExpand: (key: string) => void
  toggleGroup: (key: string, checked: boolean) => void
  selectVariant: (group: CandidateGroup, variant: ComparedCandidate) => void
  onInspectSource?: (candidate: ComparedCandidate) => void
}) {
  return (
    <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
      {kindGroups.map((group, index) => {
        const active = activeVariantOf(group)
        const checked = checkedSet.has(group.key)
        const hasMultiple = group.variants.length > 1
        const expanded = Boolean(expandedGroups[group.key])
        const formatLabel =
          active.resource.kind === 'plugin' && active.resource.format
            ? (FORMAT_LABELS[active.resource.format] ?? active.resource.format)
            : undefined
        const activePlatform = platformNames(active, targetNames)
        const allPlatforms = [
          ...new Set(
            group.variants.flatMap((v) =>
              (v.readers?.length ? v.readers : [v.targetId]).map(
                (id) => targetNames.get(id) ?? id,
              ),
            ),
          ),
        ]
        const summary = summarizeVariant(active)
        const conflictInfo = active.conflictWithRepository
          ? describeRepositoryConflict(active)
          : null

        return (
          <div
            key={group.key}
            className={
              index > 0
                ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                : ''
            }
          >
            <div
              onClick={() =>
                hasMultiple
                  ? toggleExpand(group.key)
                  : toggleGroup(group.key, !checked)
              }
              className="flex items-center justify-between gap-4 px-4 py-3.5 cursor-pointer transition-colors hover:bg-[var(--aw-surface-hover)]"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <Checkbox
                  checked={checked}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) =>
                    toggleGroup(group.key, event.target.checked)
                  }
                />
                <KindIcon kind={group.kind} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium text-sm text-[var(--aw-text)] truncate">
                      {group.name}
                    </span>
                    {formatLabel && (
                      <Tag
                        variant="filled"
                        color={
                          active.resource.format === 'portable'
                            ? 'blue'
                            : 'default'
                        }
                        className="m-0! text-[11px]"
                      >
                        {formatLabel}
                      </Tag>
                    )}
                    {active.version && (
                      <Tag className="m-0! text-[11px]">v{active.version}</Tag>
                    )}
                    {active.conflictWithRepository ? (
                      <>
                        <Tooltip title={conflictInfo?.detail}>
                          <Tag
                            variant="filled"
                            color={
                              conflictInfo?.nonCoreOnly ? 'cyan' : 'orange'
                            }
                            className="m-0! text-[11px]"
                          >
                            {conflictInfo?.nonCoreOnly
                              ? '非核心差异 · 允许导入'
                              : '有变更 · 覆盖仓库'}
                          </Tag>
                        </Tooltip>
                        {conflictInfo?.badge && (
                          <Tooltip title={conflictInfo.detail}>
                            <Tag
                              variant="filled"
                              color={conflictInfo.badge.color}
                              className="m-0! text-[11px]"
                            >
                              {conflictInfo.badge.label}
                            </Tag>
                          </Tooltip>
                        )}
                      </>
                    ) : (
                      <Tag
                        variant="filled"
                        color="green"
                        className="m-0! text-[11px]"
                      >
                        新增
                      </Tag>
                    )}
                    {active.resource.kind === 'plugin' &&
                      Boolean(active.resource.unsupported?.length) && (
                        <Tooltip
                          title={`包含 ${active.resource.unsupported!.join('、')} 等平台扩展：允许正常导入中央仓库，分发到不支持该能力的平台时会自动跳过并提示。`}
                        >
                          <Tag
                            variant="filled"
                            color="purple"
                            className="m-0! text-[11px]"
                          >
                            含 {active.resource.unsupported!.join(' / ')}
                          </Tag>
                        </Tooltip>
                      )}
                    {hasMultiple && (
                      <Tag
                        variant="filled"
                        color="geekblue"
                        className="m-0! text-[11px]"
                      >
                        {group.variants.length} 个平台版本
                      </Tag>
                    )}
                  </div>
                  <div className="text-xs text-[var(--aw-text-muted)] mt-0.5 truncate">
                    {[
                      hasMultiple
                        ? `已选：${activePlatform}（全部：${allPlatforms.join(' / ')}）`
                        : activePlatform,
                      summary,
                      active.description,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {onInspectSource && (
                  <Button
                    size="small"
                    type="text"
                    icon={<FileTextOutlined />}
                    onClick={(event) => {
                      event.stopPropagation()
                      onInspectSource(active)
                    }}
                  >
                    原文件
                  </Button>
                )}
                {hasMultiple && (
                  <span className="inline-flex items-center gap-1 text-xs text-[var(--aw-text-muted)] shrink-0">
                    <span>{expanded ? '收起平台' : '切换平台'}</span>
                    {expanded ? (
                      <DownOutlined className="text-[10px]" />
                    ) : (
                      <RightOutlined className="text-[10px]" />
                    )}
                  </span>
                )}
              </div>
            </div>

            {hasMultiple && expanded && (
              <div className="px-4 pb-3.5 pl-12 flex flex-col gap-2 bg-[var(--aw-subtle)]/40">
                <div className="text-xs text-[var(--aw-text-muted)] pt-2">
                  以下平台存在同名但文件不完全一致的版本，点击选择要导入的来源：
                </div>
                <div className="flex flex-col gap-1.5">
                  {group.variants.map((variant) => {
                    const selected = variant.id === active.id
                    const vPlatform = platformNames(variant, targetNames)
                    const vSummary = summarizeVariant(variant)
                    return (
                      <div
                        key={variant.id}
                        onClick={() => selectVariant(group, variant)}
                        className={`flex items-start gap-2.5 rounded-lg border border-solid px-3 py-2 cursor-pointer transition-colors ${
                          selected
                            ? 'border-[var(--aw-accent)] bg-[var(--aw-surface)]'
                            : 'border-[var(--aw-border)] bg-[var(--aw-surface)]/70 hover:bg-[var(--aw-surface)]'
                        }`}
                      >
                        <Radio
                          checked={selected}
                          className="mt-0.5 mr-0!"
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => selectVariant(group, variant)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Tag
                              variant="filled"
                              color={selected ? 'blue' : 'default'}
                              className="m-0! text-[11px]"
                            >
                              {vPlatform}
                            </Tag>
                            {variant.resource.format === 'portable' && (
                              <Tag
                                variant="filled"
                                color="cyan"
                                className="m-0! text-[11px]"
                              >
                                标准协议
                              </Tag>
                            )}
                            {variant.version && (
                              <Tag className="m-0! text-[11px]">
                                v{variant.version}
                              </Tag>
                            )}
                            {vSummary && (
                              <span className="text-xs text-[var(--aw-text-muted)]">
                                {vSummary}
                              </span>
                            )}
                          </div>
                          {variant.physicalPath && (
                            <div className="text-[11px] font-mono text-[var(--aw-text-muted)] mt-1 truncate">
                              {variant.physicalPath}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
