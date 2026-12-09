import { canRecommendLocalImport, resourcesMatch } from '@agentweave/protocol'
import type {
  ComparedCandidate,
  LocalRemoval,
  ResourceKind,
  ScanIssue,
  Selection,
} from '@agentweave/protocol'
import {
  canAutoSelectLocalCandidate,
  isInRepository,
  isRowCheckboxDisabled,
  toggleLocalSelection,
} from './import-selection-core.js'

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

export function sortPlatforms(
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

export function formatVersionLabel(version: string) {
  return /^[vV]/u.test(version) ? version : `v${version}`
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
