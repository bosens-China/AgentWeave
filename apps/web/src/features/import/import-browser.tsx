import { useState } from 'react'
import type { ResourceKind, Scan, Scope, Selection } from '@agentweave/protocol'
import { Button, Card, Input, Segmented, Switch, Tabs, Tooltip } from 'antd'
import { CloudDownloadOutlined, SearchOutlined } from '@ant-design/icons'
import {
  kindOptions,
  resourceKinds,
  useConfirmDiscard,
} from '../../lib/resource-kinds'
import { ImportPlatformSidebar } from './import-platform-sidebar'
import { ImportSourceDrawer } from './import-source-drawer'
import {
  buildFlatImportRows,
  candidateLabels,
  isCollapsibleDuplicate,
  isInRepository,
  type ImportFilter,
} from './import-selection'
import { LocalImportList } from './local-import-list'
import { useImportSource } from './use-import-source'

export function ImportBrowser({
  scan,
  loading,
  kind,
  onKindChange,
  importing,
  chosen,
  setChosen,
  onImport,
  onScan,
  onDirtyChange,
  onRestore,
}: {
  scan: Scan
  loading: boolean
  kind: ResourceKind
  onKindChange: (kind: ResourceKind) => void
  importing: boolean
  chosen: Selection[]
  setChosen: (value: Selection[]) => void
  onImport: (kind: ResourceKind, selections: Selection[]) => void
  onScan: (scan: Scan) => void
  onDirtyChange: (dirty: boolean) => void
  onRestore: (scope: Scope) => void
}) {
  const confirmDiscard = useConfirmDiscard()
  const totalCounts = new Map<ResourceKind, number>()
  for (const { resource } of scan.candidates)
    totalCounts.set(resource.kind, (totalCounts.get(resource.kind) ?? 0) + 1)
  for (const { kind: itemKind } of scan.issues)
    totalCounts.set(itemKind, (totalCounts.get(itemKind) ?? 0) + 1)
  for (const { kind: itemKind } of scan.localChanges.removed)
    totalCounts.set(itemKind, (totalCounts.get(itemKind) ?? 0) + 1)

  const [selectedTarget, setSelectedTarget] = useState<string | null>(null)
  const [filter, setFilter] = useState<ImportFilter>('all')
  const [query, setQuery] = useState('')
  const [hideDuplicates, setHideDuplicates] = useState(true)
  const [hideInRepo, setHideInRepo] = useState(true)
  const [hideBuiltin, setHideBuiltin] = useState(true)

  const {
    active,
    source,
    pluginFiles,
    activePath,
    draft,
    dirty,
    reading,
    saving,
    closePreview,
    open,
    openPluginFile,
    save,
    updateDraft,
    guardDiscard,
  } = useImportSource({
    chosen,
    setChosen,
    importing,
    onScan,
    onDirtyChange,
    confirmDiscard,
  })

  const selectedSet = new Set(chosen.map(({ id }) => id))
  const candidateById = new Map(scan.candidates.map((item) => [item.id, item]))
  const issueById = new Map(scan.issues.map((item) => [item.id, item]))
  const targetNames = new Map(scan.targets.map(({ id, name }) => [id, name]))

  const kindCandidates = scan.candidates.filter(
    ({ resource }) => resource.kind === kind,
  )
  const kindIssues = scan.issues.filter((item) => item.kind === kind)
  const kindRemoved = scan.localChanges.removed.filter(
    (item) => item.kind === kind,
  )

  const platforms = scan.targets.map((target) => {
    const entries = kindCandidates.filter(
      (item) =>
        item.readers?.includes(target.id) || item.targetId === target.id,
    )
    const issuesCount = kindIssues.filter(
      ({ targetId }) => targetId === target.id,
    ).length
    const removedCount = kindRemoved.filter(
      ({ targetId }) => targetId === target.id,
    ).length
    const inRepoCount = entries.filter(isInRepository).length
    const importableCount = entries.length - inRepoCount
    const selectedCount = entries.filter(
      (item) => !isInRepository(item) && selectedSet.has(item.id),
    ).length
    const total = entries.length + issuesCount + removedCount
    return {
      ...target,
      total,
      inRepoCount,
      importableCount,
      selectedCount,
    }
  })

  const activeTargetId =
    selectedTarget === '__all__'
      ? null
      : selectedTarget && platforms.some(({ id }) => id === selectedTarget)
        ? selectedTarget
        : ((platforms.find(({ total }) => total > 0) ?? platforms[0])?.id ??
          null)

  const scopedCandidates = kindCandidates.filter(
    (item) =>
      !activeTargetId ||
      item.readers?.includes(activeTargetId) ||
      item.targetId === activeTargetId,
  )
  const scopedIssues = kindIssues.filter(
    ({ targetId }) => !activeTargetId || targetId === activeTargetId,
  )
  const scopedRemoved = kindRemoved.filter(
    ({ targetId }) => !activeTargetId || targetId === activeTargetId,
  )
  const totalDuplicatesInScope = scopedCandidates.filter((item) =>
    isCollapsibleDuplicate(candidateLabels(item, scan.candidates, chosen)),
  ).length
  const totalBuiltinInScope =
    kind === 'plugin'
      ? scopedCandidates.filter((item) => item.builtin).length +
        scopedIssues.filter((item) => item.builtin).length
      : 0

  const { rows, visibleCandidates, labels, hiddenDuplicateCount } =
    buildFlatImportRows({
      scan,
      kind,
      targetId: activeTargetId,
      filter,
      query,
      hideDuplicates,
      hideInRepo,
      hideBuiltin: kind === 'plugin' && hideBuiltin,
      chosen,
    })

  const reviewableIds = rows
    .filter(
      (row) =>
        row.type === 'candidate' || (row.type === 'issue' && row.item.editable),
    )
    .map((row) => row.key)
  const activeReviewIndex = active ? reviewableIds.indexOf(active) : -1

  async function switchKind(next: ResourceKind) {
    if (next === kind) return
    if (!(await guardDiscard())) return
    closePreview()
    onKindChange(next)
    setFilter('all')
    setQuery('')
  }

  async function selectPlatform(next: string) {
    if (!(await guardDiscard())) return
    closePreview()
    setSelectedTarget(next)
    setFilter('all')
  }

  const kindChosen = chosen.filter(({ id }) => {
    const candidate = candidateById.get(id)
    return (
      candidate &&
      candidate.resource.kind === kind &&
      !isInRepository(candidate)
    )
  })
  const kindLabel = resourceKinds[kind].label

  const importableCount = scopedCandidates.filter(
    (item) => !isInRepository(item),
  ).length
  const inRepoCount = scopedCandidates.length - importableCount
  const addedCount = scopedCandidates.filter(
    ({ localChange }) => localChange === 'added',
  ).length
  const updatedCount = scopedCandidates.filter(
    ({ localChange }) => localChange === 'updated',
  ).length

  const actionableIssuesCount = scopedIssues.filter(
    (item) => !item.builtin,
  ).length
  const filterOptions: { label: string; value: ImportFilter }[] = [
    { label: '全部', value: 'all' },
    { label: `可导入 ${importableCount}`, value: 'importable' },
    { label: `已在仓库 ${inRepoCount}`, value: 'inRepo' },
    ...(addedCount > 0
      ? [{ label: `新增 ${addedCount}`, value: 'added' as const }]
      : []),
    ...(updatedCount > 0
      ? [{ label: `修改 ${updatedCount}`, value: 'updated' as const }]
      : []),
    ...(scopedRemoved.length > 0
      ? [{ label: `已移除 ${scopedRemoved.length}`, value: 'removed' as const }]
      : []),
    ...(actionableIssuesCount > 0
      ? [{ label: `需处理 ${actionableIssuesCount}`, value: 'issues' as const }]
      : []),
  ]
  const effectiveFilter = filterOptions.some(({ value }) => value === filter)
    ? filter
    : 'all'

  const activeCandidate = active ? candidateById.get(active) : undefined
  const activeIssue = active ? issueById.get(active) : undefined
  const activeTitle =
    activeCandidate?.resource.name ??
    activeIssue?.name ??
    source?.name ??
    '原文件审阅'
  const activePlatformName = activeCandidate
    ? (targetNames.get(activeCandidate.targetId) ?? activeCandidate.targetId)
    : activeIssue
      ? (targetNames.get(activeIssue.targetId) ?? activeIssue.targetId)
      : ''

  const busy = loading || saving || importing

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <Tabs
        activeKey={kind}
        className="shrink-0"
        onChange={(key) => {
          const option = kindOptions.find(({ value }) => value === key)
          if (option) void switchKind(option.value)
        }}
        tabBarExtraContent={
          <Tooltip
            title={dirty ? '请先保存或放弃原文件修改后再导入' : undefined}
          >
            <span>
              <Button
                type="primary"
                icon={<CloudDownloadOutlined />}
                loading={importing}
                disabled={!kindChosen.length || loading || saving || dirty}
                onClick={() => onImport(kind, kindChosen)}
              >
                导入 {kindLabel}
                {kindChosen.length ? `（${kindChosen.length}）` : ''}
              </Button>
            </span>
          </Tooltip>
        }
        items={kindOptions.map(({ value, label }) => ({
          key: value,
          label: (
            <span className="inline-flex items-center gap-2">
              {label}
              <span className="text-xs text-muted">
                {totalCounts.get(value) ?? 0}
              </span>
            </span>
          ),
          disabled: value !== kind && busy,
        }))}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[224px_minmax(0,1fr)] gap-4 flex-1 min-h-0 items-stretch">
        <ImportPlatformSidebar
          platforms={platforms}
          activeTargetId={activeTargetId}
          loading={loading}
          busy={busy}
          totalChosen={kindChosen.length}
          totalCandidates={kindCandidates.length}
          onSelect={(targetId) => void selectPlatform(targetId)}
        />

        <Card
          styles={{
            body: {
              padding: 0,
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
            },
          }}
          className="min-w-0 flex flex-col h-auto lg:h-[calc(100vh-236px)] lg:min-h-[380px] lg:max-h-[760px] overflow-hidden"
        >
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-b-solid border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)]">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <Input
                prefix={<SearchOutlined className="text-muted" />}
                placeholder="搜索名称或描述"
                aria-label="搜索资源名称或描述"
                className="w-52 max-w-full"
                allowClear
                value={query}
                disabled={loading}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Segmented
                aria-label={`按状态筛选 ${kindLabel}`}
                options={filterOptions}
                value={effectiveFilter}
                disabled={busy}
                onChange={(value) => setFilter(value)}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {inRepoCount > 0 && (
                <label className="inline-flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
                  <Switch
                    size="small"
                    checked={hideInRepo}
                    disabled={busy}
                    onChange={setHideInRepo}
                  />
                  隐藏已在仓库（{inRepoCount}）
                </label>
              )}
              {totalBuiltinInScope > 0 && (
                <label className="inline-flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
                  <Switch
                    size="small"
                    checked={hideBuiltin}
                    disabled={busy}
                    onChange={setHideBuiltin}
                  />
                  隐藏内置（{totalBuiltinInScope}）
                </label>
              )}
              {totalDuplicatesInScope > 0 && (
                <label className="inline-flex items-center gap-2 text-xs text-muted cursor-pointer select-none">
                  <Switch
                    size="small"
                    checked={hideDuplicates}
                    disabled={busy}
                    onChange={setHideDuplicates}
                  />
                  隐藏同内容重复（{totalDuplicatesInScope}）
                </label>
              )}
            </div>
          </div>
          <LocalImportList
            scan={scan}
            loading={loading}
            kind={kind}
            targetId={activeTargetId}
            rows={rows}
            visibleCandidates={visibleCandidates}
            labels={labels}
            hiddenDuplicateCount={hiddenDuplicateCount}
            onShowDuplicates={() => setHideDuplicates(false)}
            chosen={chosen}
            setChosen={setChosen}
            active={active}
            disabled={busy}
            onOpen={open}
            onRestore={onRestore}
          />
        </Card>
      </div>

      <ImportSourceDrawer
        active={active}
        kind={kind}
        source={source}
        pluginFiles={pluginFiles}
        activePath={activePath}
        draft={draft}
        dirty={dirty}
        reading={reading}
        saving={saving}
        importing={importing}
        busy={busy}
        activeTitle={activeTitle}
        activePlatformName={activePlatformName}
        activeCandidate={activeCandidate}
        activeIssue={activeIssue}
        activeReviewIndex={activeReviewIndex}
        reviewableIds={reviewableIds}
        candidates={scan.candidates}
        chosen={chosen}
        selectedSet={selectedSet}
        onSetChosen={setChosen}
        onOpen={(id, targetKind) => void open(id, targetKind)}
        onOpenPluginFile={(path) => void openPluginFile(path)}
        onDraftChange={updateDraft}
        onSave={(content, successText) => void save(content, successText)}
        onClose={() => {
          if (saving || importing) return
          void (async () => {
            if (await guardDiscard()) closePreview()
          })()
        }}
      />
    </div>
  )
}
