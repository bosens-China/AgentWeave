import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  Alert,
  App,
  Button,
  Collapse,
  Empty,
  Input,
  Segmented,
  Spin,
} from 'antd'
import {
  DownloadOutlined,
  FileTextOutlined,
  GithubOutlined,
  ScanOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import type {
  ComparedCandidate,
  ResourceKind,
  Selection,
} from '@agentweave/protocol'
import { errorMessage, request } from '../../../lib/api'
import { resourceKinds, useConfirmDiscard } from '../../../lib/resource-kinds'
import { ImportSourceDrawer } from '../import-source-drawer'
import { useImportSource } from '../use-import-source'
import { useLocalScan } from './use-local-scan'
import {
  LocalCandidateGroups,
  type CandidateGroup,
} from './local-candidate-groups'
import { fileCountOf } from './local-candidate-utils'

const KIND_TABS: Array<{ value: ResourceKind; label: string }> = [
  { value: 'plugin', label: '插件' },
  { value: 'skill', label: 'Skills' },
  { value: 'mcp', label: 'MCP' },
]

function groupKeyOf(candidate: ComparedCandidate): string {
  return `${candidate.resource.kind}:${candidate.resource.id.toLowerCase()}`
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

export function LocalCheckPage({
  initialized,
  onChanged,
  onRegisterRefresh,
  onLoadingChange,
  onDirtyChange,
}: {
  initialized: boolean
  onChanged: () => void | Promise<void>
  onRegisterRefresh?: (fn: (() => void) | null) => void
  onLoadingChange?: (loading: boolean) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const confirmDiscard = useConfirmDiscard()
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
  const [inspectKind, setInspectKind] = useState<ResourceKind>('plugin')
  const { scan, error, loading, setScan, refresh } = useLocalScan(saving)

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

  const noopDirty = useCallback(
    (dirty: boolean) => {
      onDirtyChange?.(dirty)
    },
    [onDirtyChange],
  )
  const currentSelections = useMemo<Selection[]>(
    () =>
      kindSelectedItems.map((item) => ({
        id: item.id,
        ...(item.status === 'conflict' && { replace: true }),
      })),
    [kindSelectedItems],
  )
  const sourceState = useImportSource({
    chosen: currentSelections,
    setChosen: () => {},
    importing: saving,
    onScan: setScan,
    onDirtyChange: noopDirty,
    confirmDiscard,
  })
  const activeInspectCandidate = scan?.candidates.find(
    (item) => item.id === sourceState.active,
  )
  const activeInspectIssue = issues.find(
    (item) => item.id === sourceState.active,
  )
  const activeInspectGroup = activeInspectCandidate
    ? groups.find((g) => g.key === groupKeyOf(activeInspectCandidate))
    : undefined
  const activeInspectTitle =
    activeInspectCandidate?.resource.name ??
    activeInspectIssue?.name ??
    sourceState.source?.name ??
    '原文件'
  const activeInspectPlatforms = activeInspectCandidate
    ? (activeInspectCandidate.readers?.length
        ? activeInspectCandidate.readers
        : [activeInspectCandidate.targetId]
      ).map((id) => targetNames.get(id) ?? id)
    : activeInspectIssue
      ? [
          targetNames.get(activeInspectIssue.targetId) ??
            activeInspectIssue.targetId,
        ]
      : []
  const inspectableIds = useMemo(
    () => kindGroups.map((group) => activeVariantOf(group).id),
    [kindGroups, activeVariantOf],
  )

  function inspectCandidate(candidate: ComparedCandidate) {
    setInspectKind(candidate.resource.kind)
    void sourceState.open(candidate.id, candidate.resource.kind)
  }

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
              placeholder={
                activeKind === 'plugin'
                  ? '搜索待导入插件…'
                  : `搜索待导入 ${resourceKinds[activeKind].label}…`
              }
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
                    : activeKind === 'plugin'
                      ? '没有新的或变更的插件（已导入且一致的资源自动隐藏）'
                      : `没有新的或变更的 ${resourceKinds[activeKind].label}（已导入且一致的资源自动隐藏）`
                }
              />
            </div>
          ) : (
            <LocalCandidateGroups
              kindGroups={kindGroups}
              activeVariantOf={activeVariantOf}
              checkedSet={checkedSet}
              expandedGroups={expandedGroups}
              targetNames={targetNames}
              toggleExpand={toggleExpand}
              toggleGroup={toggleGroup}
              selectVariant={selectVariant}
              onInspectSource={inspectCandidate}
            />
          )}

          {issues.length > 0 && (
            <Collapse
              size="small"
              items={[
                {
                  key: 'issues',
                  label: `跳过 ${issues.length} 项格式异常的本机资源`,
                  children: (
                    <div className="flex flex-col gap-2 text-xs text-[var(--aw-text-muted)]">
                      {issues.map((issue) => (
                        <div
                          key={issue.id}
                          className="flex items-center justify-between gap-3"
                        >
                          <span className="wrap-anywhere">{issue.warning}</span>
                          <Button
                            size="small"
                            type="link"
                            icon={<FileTextOutlined />}
                            className="shrink-0 p-0! h-auto!"
                            onClick={() => {
                              setInspectKind(issue.kind)
                              void sourceState.open(issue.id, issue.kind)
                            }}
                          >
                            查看并修复
                          </Button>
                        </div>
                      ))}
                    </div>
                  ),
                },
              ]}
            />
          )}

          <ImportSourceDrawer
            active={sourceState.active}
            kind={inspectKind}
            source={sourceState.source}
            pluginFiles={sourceState.pluginFiles}
            activePath={sourceState.activePath}
            draft={sourceState.draft}
            dirty={sourceState.dirty}
            reading={sourceState.reading}
            saving={sourceState.saving}
            importing={saving}
            busy={sourceState.saving || saving}
            activeTitle={activeInspectTitle}
            activePlatformNames={activeInspectPlatforms}
            activeCandidate={activeInspectCandidate}
            activeChecked={
              activeInspectGroup
                ? checkedSet.has(activeInspectGroup.key)
                : false
            }
            onToggleActive={
              activeInspectGroup
                ? (checked) => toggleGroup(activeInspectGroup.key, checked)
                : undefined
            }
            onOverwriteCandidate={
              activeInspectCandidate
                ? (candidate) => {
                    void handleImport([candidate])
                    sourceState.closePreview()
                  }
                : undefined
            }
            activeIssue={activeInspectIssue}
            activeReviewIndex={inspectableIds.indexOf(sourceState.active)}
            reviewableIds={inspectableIds}
            candidates={scan?.candidates ?? []}
            chosen={currentSelections}
            selectedSet={new Set(currentSelections.map((s) => s.id))}
            onSetChosen={() => {}}
            onOpen={(id) => {
              const found = scan?.candidates.find((item) => item.id === id)
              if (found) inspectCandidate(found)
            }}
            onOpenPluginFile={(path) => void sourceState.openPluginFile(path)}
            onDraftChange={sourceState.updateDraft}
            onSave={(content, successText) =>
              void sourceState.save(content, successText)
            }
            onClose={() => {
              void sourceState.guardDiscard().then((ok) => {
                if (ok) sourceState.closePreview()
              })
            }}
          />
        </>
      )}
    </div>
  )
}
