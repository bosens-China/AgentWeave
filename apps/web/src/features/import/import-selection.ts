import {
  canRecommendLocalImport,
  compareVersions,
  resourcesMatch,
} from '@agentweave/protocol'
export { suggestedLocalSelections } from '@agentweave/protocol'
import type {
  ComparedCandidate,
  LocalRemoval,
  ResourceKind,
  Scan,
  ScanIssue,
  Selection,
} from '@agentweave/protocol'

export type ImportFilter =
  | 'all'
  | 'importable'
  | 'inRepo'
  | 'added'
  | 'updated'
  | 'removed'
  | 'issues'

export function isInRepository(candidate: ComparedCandidate) {
  return candidate.status === 'same'
}

export function matchesImportFilter(
  item: ComparedCandidate,
  filter: ImportFilter,
) {
  if (filter === 'all') return true
  if (filter === 'importable') return !isInRepository(item)
  if (filter === 'inRepo') return isInRepository(item)
  return item.localChange === filter
}

export function platformSelections(
  platform: ComparedCandidate[],
  candidates: ComparedCandidate[],
  chosen: Selection[],
) {
  const platformIds = new Set(
    platform.filter((item) => !isInRepository(item)).map(({ id }) => id),
  )
  const selected = chosen.filter(({ id }) => platformIds.has(id)).length
  let next = chosen
  for (const candidate of platform) {
    if (
      isInRepository(candidate) ||
      candidate.builtin ||
      candidate.conflictWithRepository ||
      candidate.componentConflict?.length ||
      candidate.componentAlternatives?.length ||
      candidate.bundledBy?.some((id) =>
        next.some((entry) => entry.id === id),
      ) ||
      next.some(({ id }) => id === candidate.id)
    )
      continue
    if (
      candidate.status === 'conflict' &&
      candidateLabels(candidate, candidates, next).conflict
    )
      continue
    const proposed = toggleLocalSelection(candidate, candidates, next, true)
    if (proposed.length === next.length + 1) next = proposed
  }
  return {
    selected,
    complete: selected > 0 && next === chosen,
    canToggle: selected > 0 || next !== chosen,
    next:
      next === chosen ? chosen.filter(({ id }) => !platformIds.has(id)) : next,
  }
}

export function tabSelections(
  entries: ComparedCandidate[],
  candidates: ComparedCandidate[],
  chosen: Selection[],
) {
  return platformSelections(entries, candidates, chosen)
}

export function candidateLabels(
  candidate: ComparedCandidate,
  candidates: ComparedCandidate[],
  chosen: Selection[],
) {
  const inRepository = isInRepository(candidate)
  const group = candidates.filter((item) =>
    resourcesMatch(item.resource, candidate.resource),
  )
  const selected = group.find((item) => chosen.some(({ id }) => id === item.id))
  const conflictingPeer = group.find(
    (item) => item.contentHash !== candidate.contentHash,
  )
  const preferred =
    selected ??
    group.find((item) => isInRepository(item)) ??
    group.find(canRecommendLocalImport) ??
    group[0]
  const reference =
    !selected && !inRepository && conflictingPeer
      ? conflictingPeer
      : preferred?.id === candidate.id
        ? undefined
        : preferred
  const conflict =
    !inRepository &&
    (!!candidate.componentConflict?.length ||
      !!candidate.conflictWithRepository ||
      (!!reference && reference.contentHash !== candidate.contentHash))
  const duplicate =
    !inRepository &&
    !conflict &&
    (!!candidate.bundledBy?.some((id) => chosen.some((s) => s.id === id)) ||
      reference?.contentHash === candidate.contentHash)
  return { inRepository, duplicate, conflict, reference }
}

export function hasVersionConflict(
  candidate: ComparedCandidate,
  candidates: ComparedCandidate[],
) {
  return candidates.some(
    (other) =>
      resourcesMatch(other.resource, candidate.resource) &&
      other.contentHash !== candidate.contentHash,
  )
}

export function canAutoSelectLocalCandidate(
  candidate: ComparedCandidate,
  candidates: ComparedCandidate[],
) {
  return (
    canRecommendLocalImport(candidate) &&
    !hasVersionConflict(candidate, candidates)
  )
}

export function defaultLocalTableSelections(
  candidates: ComparedCandidate[],
): Selection[] {
  const preferred: ComparedCandidate[] = []
  for (const candidate of candidates) {
    if (
      !canAutoSelectLocalCandidate(candidate, candidates) ||
      preferred.some((item) =>
        resourcesMatch(item.resource, candidate.resource),
      )
    )
      continue
    preferred.push(candidate)
  }
  return preferred.map(({ id }) => ({ id }))
}

export function isCollapsibleDuplicate({
  inRepository,
  conflict,
  duplicate,
}: {
  inRepository?: boolean
  conflict: boolean
  duplicate: boolean
}) {
  return duplicate && !conflict && !inRepository
}

export function toggleLocalSelection(
  candidate: ComparedCandidate,
  candidates: ComparedCandidate[],
  chosen: Selection[],
  checked: boolean,
): Selection[] {
  if (!checked) return chosen.filter(({ id }) => id !== candidate.id)
  if (isInRepository(candidate)) return chosen
  return [
    ...chosen.filter(({ id }) => {
      if (
        candidate.bundledBy?.includes(id) ||
        candidate.componentAlternatives?.includes(id)
      )
        return false
      const item = candidates.find((entry) => entry.id === id)
      if (item?.bundledBy?.includes(candidate.id)) return false
      return (
        !item ||
        !resourcesMatch(item.resource, candidate.resource) ||
        item.contentHash === candidate.contentHash
      )
    }),
    {
      id: candidate.id,
      ...(candidate.conflictWithRepository && { replace: true }),
    },
  ]
}

export function isRowCheckboxDisabled(candidate: ComparedCandidate) {
  return isInRepository(candidate) || Boolean(candidate.conflictWithRepository)
}

export type MergedCandidateRow = {
  type: 'candidate'
  key: string
  item: ComparedCandidate
  members: ComparedCandidate[]
  memberIds: string[]
  platforms: string[]
  paths: string[]
  isChild?: boolean
  parentKey?: string
  versionHint?: 'newer' | 'older'
}

export type ConflictGroupRow = {
  type: 'conflict-group'
  key: string
  kind: ResourceKind
  name: string
  description?: string
  platforms: string[]
  smartHint: string
  children: MergedCandidateRow[]
}

export type FlatImportRow =
  | MergedCandidateRow
  | ConflictGroupRow
  | { type: 'issue'; key: string; item: ScanIssue; platforms: string[] }
  | { type: 'removed'; key: string; item: LocalRemoval; platforms: string[] }

function candidatePlatforms(candidate: ComparedCandidate): string[] {
  return candidate.readers?.length ? candidate.readers : [candidate.targetId]
}

function sortPlatforms(
  ids: Iterable<string>,
  targetOrder: Map<string, number>,
): string[] {
  return [...new Set(ids)].sort((left, right) => {
    const leftIndex = targetOrder.get(left) ?? Number.MAX_SAFE_INTEGER
    const rightIndex = targetOrder.get(right) ?? Number.MAX_SAFE_INTEGER
    if (leftIndex !== rightIndex) return leftIndex - rightIndex
    return left.localeCompare(right)
  })
}

export function mergeCandidates(
  candidates: ComparedCandidate[],
  targets: { id: string }[] = [],
  chosen: Selection[] = [],
): MergedCandidateRow[] {
  const targetOrder = new Map(targets.map(({ id }, index) => [id, index]))
  const selectedIds = new Set(chosen.map(({ id }) => id))
  const buckets = new Map<string, ComparedCandidate[][]>()

  for (const item of candidates) {
    const bucketKey = `${item.resource.kind}:${item.contentHash}:${item.builtin ? '1' : '0'}`
    const groups = buckets.get(bucketKey) ?? []
    const match = groups.find((group) =>
      resourcesMatch(group[0].resource, item.resource),
    )
    if (match) {
      match.push(item)
    } else {
      groups.push([item])
      buckets.set(bucketKey, groups)
    }
  }

  const merged: MergedCandidateRow[] = []
  for (const groups of buckets.values()) {
    for (const members of groups) {
      const representative =
        members.find((member) => selectedIds.has(member.id)) ??
        members.find((member) => isInRepository(member)) ??
        members.find(canRecommendLocalImport) ??
        members[0]
      const platforms = sortPlatforms(
        members.flatMap(candidatePlatforms),
        targetOrder,
      )
      const paths = [
        ...new Set(
          members
            .map((member) => member.physicalPath)
            .filter((path): path is string => Boolean(path)),
        ),
      ]
      let updatedAt = representative.updatedAt
      for (const member of members) {
        if (updatedAtMs(member.updatedAt) > updatedAtMs(updatedAt)) {
          updatedAt = member.updatedAt
        }
      }
      const localChange = members.some((m) => m.localChange === 'updated')
        ? 'updated'
        : members.some((m) => m.localChange === 'added')
          ? 'added'
          : undefined

      merged.push({
        type: 'candidate',
        key: representative.id,
        item: {
          ...representative,
          ...(updatedAt ? { updatedAt } : {}),
          ...(localChange ? { localChange } : {}),
        },
        members,
        memberIds: members.map(({ id }) => id),
        platforms,
        paths,
      })
    }
  }
  return merged
}

export function toggleMergedRowSelection(
  row: MergedCandidateRow,
  candidates: ComparedCandidate[],
  chosen: Selection[],
  checked: boolean,
): Selection[] {
  const memberSet = new Set(row.memberIds)
  const withoutRow = chosen.filter(({ id }) => !memberSet.has(id))
  if (!checked) return withoutRow
  if (isRowCheckboxDisabled(row.item)) return withoutRow
  return toggleLocalSelection(row.item, candidates, withoutRow, true)
}

export function mergedTableSelections(
  rows: MergedCandidateRow[],
  candidates: ComparedCandidate[],
  chosen: Selection[],
) {
  const selectableRows = rows.filter((row) => !isRowCheckboxDisabled(row.item))
  const selectedIds = new Set(chosen.map(({ id }) => id))
  const selected = selectableRows.filter((row) =>
    row.memberIds.some((id) => selectedIds.has(id)),
  ).length
  const allSelectableMemberIds = new Set(
    selectableRows.flatMap((row) => row.memberIds),
  )

  let next = chosen
  for (const row of selectableRows) {
    if (row.memberIds.some((id) => next.some((entry) => entry.id === id)))
      continue
    if (!canAutoSelectLocalCandidate(row.item, candidates)) continue
    const proposed = toggleMergedRowSelection(row, candidates, next, true)
    if (proposed.length === next.length + 1) next = proposed
  }

  return {
    selected,
    complete: selected > 0 && next === chosen,
    canToggle: selected > 0 || next !== chosen,
    next:
      next === chosen
        ? chosen.filter(({ id }) => !allSelectableMemberIds.has(id))
        : next,
  }
}

export function updatedAtMs(iso?: string) {
  if (!iso) return -1
  const time = Date.parse(iso)
  return Number.isNaN(time) ? -1 : time
}

export function formatUpdatedAt(iso?: string) {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatVersionLabel(version: string) {
  return /^[vV]/u.test(version) ? version : `v${version}`
}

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

const validSkillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function normalizeSkillName(raw: string) {
  return raw
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
}

export function fixSkillNameFrontmatter(
  content: string,
  reason?: string,
): { next: string; name: string } | null {
  const match = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(
    content,
  )
  if (!match) return null
  const [, open, frontmatter, close] = match
  const lineMatch =
    /^([ \t]*name[ \t]*:[ \t]*)([^\r\n#]*?)([ \t]*(?:#.*)?)$/m.exec(frontmatter)
  if (!lineMatch) return null
  const expectedFromReason = reason?.match(/必须与目录名「([^」]+)」一致/)?.[1]
  const targetName =
    expectedFromReason && validSkillNamePattern.test(expectedFromReason)
      ? expectedFromReason
      : normalizeSkillName(lineMatch[2])
  if (!targetName || !validSkillNamePattern.test(targetName)) return null
  const currentClean = lineMatch[2].trim().replace(/^['"]|['"]$/g, '')
  if (currentClean === targetName) return null
  const nextFrontmatter = frontmatter.replace(
    lineMatch[0],
    `${lineMatch[1]}"${targetName}"${lineMatch[3]}`,
  )
  return {
    name: targetName,
    next: `${open}${nextFrontmatter}${close}${content.slice(match[0].length)}`,
  }
}

export function uniqueCandidateKey(item: ComparedCandidate): string {
  return `${item.resource.kind}:${item.resource.id.toLowerCase()}:${item.contentHash}`
}

export function countUniqueCandidates(list: ComparedCandidate[]): number {
  return new Set(list.map(uniqueCandidateKey)).size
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
