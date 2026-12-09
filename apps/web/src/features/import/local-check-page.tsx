import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Radio,
  Segmented,
  Spin,
  Tag,
} from 'antd'
import {
  DownOutlined,
  DownloadOutlined,
  GithubOutlined,
  RightOutlined,
  ScanOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import type {
  ComparedCandidate,
  ResourceKind,
  Selection,
} from '@agentweave/protocol'
import { KindIcon } from '../../components/shared'
import { errorMessage, request } from '../../lib/api'
import { resourceKinds } from '../../lib/resource-kinds'
import { useLocalScan } from './use-local-scan'

const KIND_TABS: Array<{ value: ResourceKind; label: string }> = [
  { value: 'plugin', label: '插件' },
  { value: 'skill', label: 'Skills' },
  { value: 'mcp', label: 'MCP' },
]

const FORMAT_LABELS: Record<string, string> = {
  portable: '标准协议',
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
}

type CandidateGroup = {
  key: string
  kind: ResourceKind
  name: string
  variants: ComparedCandidate[]
}

function groupKeyOf(candidate: ComparedCandidate): string {
  return `${candidate.resource.kind}:${candidate.resource.id.toLowerCase()}`
}

function fileCountOf(candidate: ComparedCandidate): number {
  return candidate.resource.files
    ? Object.keys(candidate.resource.files).length
    : 0
}

function compareVariants(a: ComparedCandidate, b: ComparedCandidate): number {
  const aPortable = a.resource.format === 'portable' ? 1 : 0
  const bPortable = b.resource.format === 'portable' ? 1 : 0
  if (aPortable !== bPortable) return bPortable - aPortable

  const aComponents = a.resource.components?.length ?? 0
  const bComponents = b.resource.components?.length ?? 0
  if (aComponents !== bComponents) return bComponents - aComponents

  const aFiles = fileCountOf(a)
  const bFiles = fileCountOf(b)
  if (aFiles !== bFiles) return bFiles - aFiles

  const aHasVer = a.version ? 1 : 0
  const bHasVer = b.version ? 1 : 0
  if (aHasVer !== bHasVer) return bHasVer - aHasVer

  return a.targetId.localeCompare(b.targetId)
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

export function LocalCheckPage({
  initialized,
  onChanged,
  onRegisterRefresh,
  onLoadingChange,
}: {
  initialized: boolean
  onChanged: () => void | Promise<void>
  onRegisterRefresh?: (fn: (() => void) | null) => void
  onLoadingChange?: (loading: boolean) => void
}) {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [selectedKind, setSelectedKind] = useState<ResourceKind | null>(null)
  const [query, setQuery] = useState('')
  const [checkedKeys, setCheckedKeys] = useState<string[] | null>(null)
  const [chosenVariants, setChosenVariants] = useState<Record<string, string>>(
    {},
  )
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  )
  const [saving, setSaving] = useState(false)
  const { scan, error, loading, refresh } = useLocalScan(saving)

  // Completely hide already-imported identical items (`status === 'same'`), builtins, and instructions
  const importable = useMemo(
    () =>
      (scan?.candidates ?? []).filter(
        (item) =>
          item.resource.kind !== 'instructions' &&
          !item.builtin &&
          item.status !== 'same',
      ),
    [scan],
  )

  // Group same-named resources across platforms into one unified row
  const groups = useMemo<CandidateGroup[]>(() => {
    const map = new Map<string, ComparedCandidate[]>()
    for (const item of importable) {
      const key = groupKeyOf(item)
      const list = map.get(key)
      if (list) list.push(item)
      else map.set(key, [item])
    }
    const result: CandidateGroup[] = []
    for (const [key, list] of map) {
      const sorted = [...list].sort(compareVariants)
      result.push({
        key,
        kind: sorted[0].resource.kind,
        name: sorted[0].resource.name,
        variants: sorted,
      })
    }
    return result
  }, [importable])

  const issues = useMemo(
    () =>
      (scan?.issues ?? []).filter(
        (item) => item.kind !== 'instructions' && !item.builtin,
      ),
    [scan],
  )

  const targetNames = useMemo(
    () => new Map((scan?.targets ?? []).map((t) => [t.id, t.name])),
    [scan],
  )

  const activeVariantOf = useCallback(
    (group: CandidateGroup): ComparedCandidate => {
      const chosenId = chosenVariants[group.key]
      return (
        group.variants.find((item) => item.id === chosenId) ?? group.variants[0]
      )
    },
    [chosenVariants],
  )

  const defaultKind =
    KIND_TABS.find(({ value }) => groups.some((group) => group.kind === value))
      ?.value ?? 'plugin'
  const activeKind = selectedKind ?? defaultKind

  const kindGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return groups.filter((group) => {
      if (group.kind !== activeKind) return false
      if (!q) return true
      return group.variants.some(
        (item) =>
          item.resource.name.toLowerCase().includes(q) ||
          item.resource.id.toLowerCase().includes(q) ||
          (item.description?.toLowerCase().includes(q) ?? false),
      )
    })
  }, [groups, activeKind, query])

  const defaultCheckedKeys = useMemo(
    () =>
      groups
        .filter((group) => !activeVariantOf(group).conflictWithRepository)
        .map((group) => group.key),
    [groups, activeVariantOf],
  )

  const activeCheckedKeys = useMemo(() => {
    const valid = new Set(groups.map((group) => group.key))
    return (checkedKeys ?? defaultCheckedKeys).filter((key) => valid.has(key))
  }, [groups, checkedKeys, defaultCheckedKeys])

  const checkedSet = new Set(activeCheckedKeys)
  const kindSelectedItems = kindGroups
    .filter((group) => checkedSet.has(group.key))
    .map((group) => activeVariantOf(group))

  const recheck = useCallback(() => {
    setCheckedKeys(null)
    setChosenVariants({})
    setExpandedGroups({})
    refresh()
  }, [refresh])

  useEffect(() => {
    onRegisterRefresh?.(recheck)
    return () => onRegisterRefresh?.(null)
  }, [onRegisterRefresh, recheck])

  useEffect(() => {
    onLoadingChange?.(loading || saving)
    return () => onLoadingChange?.(false)
  }, [onLoadingChange, loading, saving])

  function toggleGroup(groupKey: string, checked: boolean) {
    const base = activeCheckedKeys
    if (!checked) {
      setCheckedKeys(base.filter((key) => key !== groupKey))
      return
    }
    if (!base.includes(groupKey)) setCheckedKeys([...base, groupKey])
  }

  function selectVariant(group: CandidateGroup, variant: ComparedCandidate) {
    setChosenVariants((prev) => ({ ...prev, [group.key]: variant.id }))
    toggleGroup(group.key, true)
  }

  function toggleExpand(groupKey: string) {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }

  async function handleImport(items: ComparedCandidate[]) {
    setSaving(true)
    try {
      const selections: Selection[] = items.map((item) => ({
        id: item.id,
        ...(item.status === 'conflict' && { replace: true }),
      }))
      const imported = await request('import', { selections })
      if (selections.length) {
        message.success(
          `已导入 ${imported.length} 项 ${resourceKinds[activeKind].label}`,
        )
      }
      setCheckedKeys(null)
      setChosenVariants({})
      setExpandedGroups({})
      refresh()
      await onChanged()
    } catch (issue) {
      message.error(errorMessage(issue))
    } finally {
      setSaving(false)
    }
  }

  const countByKind = (kind: ResourceKind) =>
    groups.filter((group) => group.kind === kind).length

  return (
    <div className="w-full flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<'local' | 'github'>
          value="local"
          onChange={(tab) => {
            if (tab === 'github') void navigate({ to: '/github' })
          }}
          options={[
            {
              value: 'local',
              label: (
                <span className="inline-flex items-center gap-1.5 px-1">
                  <ScanOutlined />
                  <span>本机发现</span>
                </span>
              ),
            },
            {
              value: 'github',
              label: (
                <span className="inline-flex items-center gap-1.5 px-1">
                  <GithubOutlined />
                  <span>GitHub 来源</span>
                </span>
              ),
            },
          ]}
        />

        <div className="flex items-center gap-2">
          {!initialized && (
            <Button
              disabled={loading || saving}
              onClick={() => void handleImport([])}
            >
              暂不导入
            </Button>
          )}
          <Button
            icon={<SyncOutlined spin={loading} />}
            disabled={loading || saving}
            onClick={recheck}
          >
            重新扫描
          </Button>
          <Button
            type="primary"
            icon={<DownloadOutlined />}
            loading={saving}
            disabled={!kindSelectedItems.length || loading}
            onClick={() => void handleImport(kindSelectedItems)}
          >
            导入所选
            {kindSelectedItems.length ? ` (${kindSelectedItems.length})` : ''}
          </Button>
        </div>
      </div>

      {error && (
        <Alert type="error" showIcon title="本机扫描失败" description={error} />
      )}

      {!error && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Segmented<ResourceKind>
              value={activeKind}
              onChange={(next) => {
                setSelectedKind(next)
                setQuery('')
              }}
              options={KIND_TABS.map(({ value, label }) => {
                const count = countByKind(value)
                return {
                  value,
                  label: count > 0 ? `${label} (${count})` : label,
                }
              })}
            />
            <Input
              prefix={
                <SearchOutlined className="text-[var(--aw-text-muted)]" />
              }
              placeholder={`搜索待导入 ${resourceKinds[activeKind].label}…`}
              className="w-56"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              allowClear
            />
          </div>

          {loading && !scan ? (
            <div className="flex items-center justify-center gap-2 py-20 text-sm text-[var(--aw-text-muted)]">
              <Spin />
              <span>正在扫描本机已安装的 Agent 平台…</span>
            </div>
          ) : kindGroups.length === 0 ? (
            <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] py-14 px-6">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  query.trim()
                    ? '没有匹配的待导入项'
                    : `没有新的或变更的 ${resourceKinds[activeKind].label}（已导入且一致的资源自动隐藏）`
                }
              />
            </div>
          ) : (
            <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
              {kindGroups.map((group, index) => {
                const active = activeVariantOf(group)
                const checked = checkedSet.has(group.key)
                const hasMultiple = group.variants.length > 1
                const expanded = Boolean(expandedGroups[group.key])
                const formatLabel =
                  active.resource.kind === 'plugin' && active.resource.format
                    ? (FORMAT_LABELS[active.resource.format] ??
                      active.resource.format)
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
                              <Tag className="m-0! text-[11px]">
                                v{active.version}
                              </Tag>
                            )}
                            {active.conflictWithRepository ? (
                              <Tag
                                variant="filled"
                                color="orange"
                                className="m-0! text-[11px]"
                              >
                                有变更 · 覆盖仓库
                              </Tag>
                            ) : (
                              <Tag
                                variant="filled"
                                color="green"
                                className="m-0! text-[11px]"
                              >
                                新增
                              </Tag>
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

                    {hasMultiple && expanded && (
                      <div className="px-4 pb-3.5 pl-12 flex flex-col gap-2 bg-[var(--aw-subtle)]/40">
                        <div className="text-xs text-[var(--aw-text-muted)] pt-2">
                          以下平台存在同名但文件不完全一致的版本，点击选择要导入的来源：
                        </div>
                        <div className="flex flex-col gap-1.5">
                          {group.variants.map((variant) => {
                            const selected = variant.id === active.id
                            const vPlatform = platformNames(
                              variant,
                              targetNames,
                            )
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
          )}

          {issues.length > 0 && (
            <Collapse
              size="small"
              items={[
                {
                  key: 'issues',
                  label: `跳过 ${issues.length} 项格式异常的本机资源`,
                  children: (
                    <div className="flex flex-col gap-1.5 text-xs text-[var(--aw-text-muted)]">
                      {issues.map((issue) => (
                        <div key={issue.id}>{issue.warning}</div>
                      ))}
                    </div>
                  ),
                },
              ]}
            />
          )}
        </>
      )}
    </div>
  )
}
