import type {
  Resource,
  ComparedCandidate,
  Selection,
  SyncChange,
  SyncPlan,
} from './index.js'

export function resourcesMatch(left: Resource, right: Resource) {
  const normalize = (value: string) => value.normalize('NFC').toLowerCase()
  return (
    left.kind === right.kind &&
    (normalize(left.id) === normalize(right.id) ||
      normalize(left.name) === normalize(right.name))
  )
}

export function suggestedLocalSelections(
  candidates: ComparedCandidate[],
): Selection[] {
  const preferred: ComparedCandidate[] = []
  for (const candidate of candidates) {
    if (
      !canRecommendLocalImport(candidate) ||
      preferred.some((item) =>
        resourcesMatch(item.resource, candidate.resource),
      )
    )
      continue
    preferred.push(candidate)
  }
  return preferred.map(({ id }) => ({ id }))
}

export function canRecommendLocalImport(candidate: ComparedCandidate) {
  return (
    candidate.status !== 'same' &&
    !candidate.builtin &&
    !candidate.conflictWithRepository &&
    !candidate.bundledBy?.length &&
    !candidate.componentConflict?.length &&
    !candidate.componentAlternatives?.length
  )
}

function changeSignature(change: SyncChange): string {
  return JSON.stringify([
    change.action,
    change.kind,
    change.key,
    change.name,
    change.path,
    change.physicalPath,
    change.contentHash,
    change.detail,
    change.localRisk,
    change.affectedTargets,
  ])
}

export function isSubsetOfConfirmed(
  fresh: SyncChange[],
  confirmed: SyncChange[],
): boolean {
  const allowed = new Map<string, number>()
  for (const change of confirmed) {
    const signature = changeSignature(change)
    allowed.set(signature, (allowed.get(signature) ?? 0) + 1)
  }
  return fresh.every((change) => {
    const signature = changeSignature(change)
    const count = allowed.get(signature) ?? 0
    if (!change.contentHash || !count) return false
    allowed.set(signature, count - 1)
    return true
  })
}

// Two different MCP server entries can share one configuration file. Skills
// and instructions occupy a complete path, regardless of their logical key.
export function conflictingWrites(plans: SyncPlan[]) {
  const writes = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const plan of plans) {
    for (const change of plan.changes) {
      const path = change.physicalPath ?? change.path
      const slot = JSON.stringify([
        path,
        ...(change.kind === 'plugin' || change.kind === 'mcp'
          ? [change.key]
          : []),
      ])
      const content = JSON.stringify([change.action, change.contentHash])
      if (writes.has(slot) && writes.get(slot) !== content) conflicts.add(path)
      writes.set(slot, content)
    }
  }
  return [...conflicts]
}
