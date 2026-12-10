import { canRecommendLocalImport, resourcesMatch } from '@agentweave/protocol'
import type { ComparedCandidate, Selection } from '@agentweave/protocol'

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
  if (isInRepository(candidate)) return true
  if (candidate.conflictWithRepository) {
    return !candidate.repositoryComparison?.pluginDifference?.nonCoreOnly
  }
  return false
}
