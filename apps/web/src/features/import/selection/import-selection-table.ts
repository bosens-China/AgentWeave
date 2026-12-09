import { compareVersions, resourcesMatch } from '@agentweave/protocol'
import type { ResourceKind, Scan, Selection } from '@agentweave/protocol'
import {
  candidateLabels,
  isInRepository,
  matchesImportFilter,
  type ImportFilter,
} from './import-selection-core.js'
import {
  formatVersionLabel,
  mergeCandidates,
  sortPlatforms,
  updatedAtMs,
  type MergedCandidateRow,
  type ConflictGroupRow,
  type FlatImportRow,
} from './import-selection-rows.js'

function groupMultiVersionRows(
  rows: MergedCandidateRow[],
  targets: { id: string; name: string }[],
): Array<MergedCandidateRow | ConflictGroupRow> {
  const targetOrder = new Map(targets.map(({ id }, index) => [id, index]))
  const targetNames = new Map(targets.map(({ id, name }) => [id, name]))
  const groups: MergedCandidateRow[][] = []

  for (const row of rows) {
    const match = groups.find((group) =>
      resourcesMatch(group[0].item.resource, row.item.resource),
    )
    if (match) match.push(row)
    else groups.push([row])
  }

  return groups.map((group) => {
    if (group.length === 1) return group[0]

    const first = group[0]
    const parentKey = `group:${first.item.resource.kind}:${first.item.resource.id.toLowerCase()}`
    const platforms = sortPlatforms(
      group.flatMap((row) => row.platforms),
      targetOrder,
    )

    // 智能对比版本号，版本号缺失时退回到更新时间对比
    const versionHints = new Map<string, 'newer' | 'older'>()
    let smartHint = `共 ${group.length} 个不同版本，请勾选下方其中一个平台版本`

    const withVersion = group.filter((row) => Boolean(row.item.version))
    let resolvedByVersion = false
    if (withVersion.length >= 2) {
      let best = withVersion[0]
      let worst = withVersion[0]
      let hasDiff = false
      for (const row of withVersion.slice(1)) {
        const cmpBest = compareVersions(row.item.version, best.item.version)
        if (cmpBest !== null && cmpBest !== 0) hasDiff = true
        if (cmpBest !== null && cmpBest > 0) best = row
        const cmpWorst = compareVersions(row.item.version, worst.item.version)
        if (cmpWorst !== null && cmpWorst < 0) worst = row
      }
      if (hasDiff && best.item.version && worst.item.version) {
        resolvedByVersion = true
        for (const row of withVersion) {
          const cmp = compareVersions(row.item.version, best.item.version)
          if (cmp === 0) versionHints.set(row.key, 'newer')
          else if (cmp !== null && cmp < 0) versionHints.set(row.key, 'older')
        }
        const bestPlatforms = best.platforms
          .map((id) => targetNames.get(id) ?? id)
          .join('、')
        smartHint = `${bestPlatforms} 版本较新（${formatVersionLabel(best.item.version)} > ${formatVersionLabel(worst.item.version)}）`
      }
    }

    if (!resolvedByVersion) {
      const withTime = group.filter(
        (row) => updatedAtMs(row.item.updatedAt) > 0,
      )
      if (withTime.length >= 2) {
        let maxTime = -1
        let minTime = Number.MAX_SAFE_INTEGER
        for (const row of withTime) {
          const ms = updatedAtMs(row.item.updatedAt)
          if (ms > maxTime) maxTime = ms
          if (ms < minTime) minTime = ms
        }
        if (maxTime > minTime) {
          const latestRows = withTime.filter(
            (row) => updatedAtMs(row.item.updatedAt) === maxTime,
          )
          for (const row of withTime) {
            versionHints.set(
              row.key,
              updatedAtMs(row.item.updatedAt) === maxTime ? 'newer' : 'older',
            )
          }
          const latestPlatforms = sortPlatforms(
            latestRows.flatMap((row) => row.platforms),
            targetOrder,
          )
            .map((id) => targetNames.get(id) ?? id)
            .join('、')
          smartHint = `${latestPlatforms} 更新更近，请按需勾选其中一个版本`
        }
      }
    }

    const children: MergedCandidateRow[] = [...group]
      .sort((left, right) => {
        const leftScore = versionHints.get(left.key) === 'newer' ? 1 : 0
        const rightScore = versionHints.get(right.key) === 'newer' ? 1 : 0
        if (rightScore !== leftScore) return rightScore - leftScore
        return (
          updatedAtMs(right.item.updatedAt) - updatedAtMs(left.item.updatedAt)
        )
      })
      .map((row) => ({
        ...row,
        isChild: true,
        parentKey,
        ...(versionHints.get(row.key) && {
          versionHint: versionHints.get(row.key),
        }),
      }))

    return {
      type: 'conflict-group',
      key: parentKey,
      kind: first.item.resource.kind,
      name: first.item.resource.name,
      description: group.find((row) => row.item.description)?.item.description,
      platforms,
      smartHint,
      children,
    }
  })
}

export function buildFlatImportRows({
  scan,
  kind,
  targetId = null,
  filter,
  query,
  hideInRepo = false,
  chosen,
}: {
  scan: Scan
  kind: ResourceKind
  targetId?: string | null
  filter: ImportFilter
  query: string
  hideInRepo?: boolean
  chosen: Selection[]
}) {
  const keyword = query.trim().toLowerCase()
  const targetNames = new Map(scan.targets.map(({ id, name }) => [id, name]))
  const matchesTarget = (id: string) => !targetId || id === targetId
  const matchesQuery = (...fields: (string | undefined)[]) => {
    if (!keyword) return true
    return fields.some((field) => field?.toLowerCase().includes(keyword))
  }

  const allScopedCandidates = scan.candidates.filter(
    (item) =>
      !item.builtin &&
      item.resource.kind === kind &&
      (matchesTarget(item.targetId) ||
        (targetId && item.readers?.includes(targetId))),
  )
  const mergedCandidates = mergeCandidates(
    allScopedCandidates,
    scan.targets,
    chosen,
  )
  const labels = new Map(
    mergedCandidates.map((row) => [
      row.item.id,
      candidateLabels(row.item, scan.candidates, chosen),
    ]),
  )

  const filteredCandidates = mergedCandidates.filter(
    (row) =>
      matchesImportFilter(row.item, filter) &&
      matchesQuery(
        row.item.resource.name,
        row.item.description,
        row.item.author,
        row.item.version,
        ...row.platforms.flatMap((id) => [id, targetNames.get(id)]),
      ),
  )
  if (kind === 'skill') {
    filteredCandidates.sort(
      (left, right) =>
        updatedAtMs(right.item.updatedAt) - updatedAtMs(left.item.updatedAt) ||
        left.item.resource.name.localeCompare(right.item.resource.name),
    )
  }

  const visibleCandidateRows: MergedCandidateRow[] = []
  for (const row of filteredCandidates) {
    if (hideInRepo && isInRepository(row.item)) continue
    visibleCandidateRows.push(row)
  }

  const groupedCandidates = groupMultiVersionRows(
    visibleCandidateRows,
    scan.targets,
  )

  const issues =
    filter === 'all' || filter === 'issues'
      ? scan.issues.filter(
          (item) =>
            !item.builtin &&
            item.kind === kind &&
            matchesTarget(item.targetId) &&
            matchesQuery(
              item.name ?? item.reason,
              item.description,
              item.targetId,
              targetNames.get(item.targetId),
            ),
        )
      : []
  const removed =
    filter === 'all' || filter === 'removed'
      ? scan.localChanges.removed.filter(
          (item) =>
            item.kind === kind &&
            matchesTarget(item.targetId) &&
            matchesQuery(
              item.name,
              item.targetId,
              targetNames.get(item.targetId),
            ),
        )
      : []

  const rows: FlatImportRow[] = [
    ...groupedCandidates,
    ...issues.map<FlatImportRow>((item) => ({
      type: 'issue',
      key: item.id,
      item,
      platforms: [item.targetId],
    })),
    ...removed.map<FlatImportRow>((item) => ({
      type: 'removed',
      key: `removed:${item.targetId}:${item.resourceId}`,
      item,
      platforms: [item.targetId],
    })),
  ]

  return { rows, visibleCandidateRows, mergedCandidates, labels }
}

export function countImportKinds(scan: Scan) {
  const totalCounts = new Map<ResourceKind, number>()
  const merged = mergeCandidates(
    scan.candidates.filter((item) => !item.builtin),
    scan.targets,
  )
  const grouped = groupMultiVersionRows(merged, scan.targets)
  for (const row of grouped) {
    const k = row.type === 'conflict-group' ? row.kind : row.item.resource.kind
    totalCounts.set(k, (totalCounts.get(k) ?? 0) + 1)
  }
  for (const issue of scan.issues) {
    if (issue.builtin) continue
    totalCounts.set(issue.kind, (totalCounts.get(issue.kind) ?? 0) + 1)
  }
  for (const { kind: itemKind } of scan.localChanges.removed)
    totalCounts.set(itemKind, (totalCounts.get(itemKind) ?? 0) + 1)

  return totalCounts
}
