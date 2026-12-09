import { useState } from 'react'
import { resourcesMatch } from '@agentweave/protocol'
import type { ResourceKind, Scan, Scope, Selection } from '@agentweave/protocol'
import { Card, Input, Segmented } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { resourceKinds, useConfirmDiscard } from '../../lib/resource-kinds'
import { ImportSourceDrawer } from './import-source-drawer'
import {
  buildFlatImportRows,
  countImportKinds,
  isInRepository,
  toggleMergedRowSelection,
  type ImportFilter,
} from './selection/import-selection'
import { LocalImportList } from './local/local-import-list'
import { useImportSource } from './use-import-source'
import { ImportTabs } from './import-tabs'

export function ImportBrowser({
  scan,
  loading,
  kind,
  onKindChange,
  importing,
  chosen,
  setChosen,
  onImport,
  onOverwriteCandidate,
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
  onOverwriteCandidate: (candidateId: string, kind: ResourceKind) => void
  onScan: (scan: Scan) => void
  onDirtyChange: (dirty: boolean) => void
  onRestore: (scope: Scope) => void
}) {
  const confirmDiscard = useConfirmDiscard()
  const totalCounts = countImportKinds(scan)

  const [filter, setFilter] = useState<ImportFilter>('importable')
  const [query, setQuery] = useState('')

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

  const kindIssues = scan.issues.filter((item) => item.kind === kind)
  const kindRemoved = scan.localChanges.removed.filter(
    (item) => item.kind === kind,
  )

  const { rows, visibleCandidateRows, mergedCandidates, labels } =
    buildFlatImportRows({
      scan,
      kind,
      filter,
      query,
      chosen,
    })

  const reviewableIds = rows.flatMap((row) => {
    if (row.type === 'conflict-group') {
      return row.children.map((child) => child.key)
    }
    if (row.type === 'candidate' || (row.type === 'issue' && row.item.editable))
      return [row.key]
    return []
  })
  const activeReviewIndex = active ? reviewableIds.indexOf(active) : -1

  async function switchKind(next: ResourceKind) {
    if (next === kind) return
    if (!(await guardDiscard())) return
    closePreview()
    onKindChange(next)
    setFilter('importable')
    setQuery('')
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

  const countLogical = (list: typeof mergedCandidates) => {
    const groups: typeof mergedCandidates = []
    for (const row of list) {
      if (
        !groups.some((existing) =>
          resourcesMatch(existing.item.resource, row.item.resource),
        )
      )
        groups.push(row)
    }
    return groups.length
  }

  const inRepoCount = countLogical(
    mergedCandidates.filter((row) => isInRepository(row.item)),
  )
  const importableCount = countLogical(
    mergedCandidates.filter((row) => !isInRepository(row.item)),
  )
  const addedCount = countLogical(
    mergedCandidates.filter((row) => row.item.localChange === 'added'),
  )
  const updatedCount = countLogical(
    mergedCandidates.filter((row) => row.item.localChange === 'updated'),
  )

  const actionableIssuesCount = kindIssues.filter(
    (item) => !item.builtin,
  ).length
  const filterOptions: { label: string; value: ImportFilter }[] = [
    { label: `可导入 ${importableCount}`, value: 'importable' },
    { label: `已在仓库 ${inRepoCount}`, value: 'inRepo' },
    { label: '全部', value: 'all' },
    ...(addedCount > 0
      ? [{ label: `新增 ${addedCount}`, value: 'added' as const }]
      : []),
    ...(updatedCount > 0
      ? [{ label: `修改 ${updatedCount}`, value: 'updated' as const }]
      : []),
    ...(kindRemoved.length > 0
      ? [{ label: `已移除 ${kindRemoved.length}`, value: 'removed' as const }]
      : []),
    ...(actionableIssuesCount > 0
      ? [{ label: `需处理 ${actionableIssuesCount}`, value: 'issues' as const }]
      : []),
  ]
  const effectiveFilter = filterOptions.some(({ value }) => value === filter)
    ? filter
    : 'importable'

  const activeMergedRow = active
    ? mergedCandidates.find(
        (row) => row.key === active || row.memberIds.includes(active),
      )
    : undefined
  const activeCandidate =
    activeMergedRow?.item ?? (active ? candidateById.get(active) : undefined)
  const activeIssue = active ? issueById.get(active) : undefined
  const activeTitle =
    activeCandidate?.resource.name ??
    activeIssue?.name ??
    source?.name ??
    '原文件审阅'
  const activePlatformNames = activeMergedRow
    ? activeMergedRow.platforms.map((id) => targetNames.get(id) ?? id)
    : activeCandidate
      ? [targetNames.get(activeCandidate.targetId) ?? activeCandidate.targetId]
      : activeIssue
        ? [targetNames.get(activeIssue.targetId) ?? activeIssue.targetId]
        : []
  const activeChecked = activeMergedRow
    ? activeMergedRow.memberIds.some((id) => selectedSet.has(id))
    : activeCandidate
      ? selectedSet.has(activeCandidate.id)
      : false

  const busy = loading || saving || importing

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <ImportTabs
        {...{
          kind,
          kindChosen,
          kindLabel,
          totalCounts,
          importing,
          loading,
          saving,
          dirty,
          busy,
          onImport,
        }}
        onSwitchKind={(next) => void switchKind(next)}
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
        className="min-w-0 flex flex-col flex-1 min-h-0 overflow-hidden"
      >
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-b-solid border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Input
              prefix={<SearchOutlined className="text-muted" />}
              placeholder="搜索名称、描述或平台"
              aria-label="搜索资源名称、描述或平台"
              className="w-56 max-w-full"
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
        </div>
        <LocalImportList
          scan={scan}
          loading={loading}
          kind={kind}
          rows={rows}
          visibleCandidateRows={visibleCandidateRows}
          labels={labels}
          chosen={chosen}
          setChosen={setChosen}
          active={active}
          disabled={busy}
          onOpen={open}
          onRestore={onRestore}
        />
      </Card>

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
        activePlatformNames={activePlatformNames}
        activeCandidate={activeCandidate}
        activeChecked={activeChecked}
        onOverwriteCandidate={(candidate) => {
          onOverwriteCandidate(candidate.id, kind)
          closePreview()
        }}
        onToggleActive={
          activeMergedRow
            ? (checked) =>
                setChosen(
                  toggleMergedRowSelection(
                    activeMergedRow,
                    scan.candidates,
                    chosen,
                    checked,
                  ),
                )
            : undefined
        }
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
