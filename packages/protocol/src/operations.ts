import type {
  Resource,
  ComparedCandidate,
  Selection,
  SyncChange,
  SyncPlan,
} from './index.js'

export function compareVersions(
  left?: string,
  right?: string,
): -1 | 0 | 1 | null {
  const cleanLeft = left?.trim().replace(/^[vV]/u, '')
  const cleanRight = right?.trim().replace(/^[vV]/u, '')
  if (!cleanLeft || !cleanRight) return null
  if (!/^\d/u.test(cleanLeft) || !/^\d/u.test(cleanRight)) return null

  const split = (value: string) => {
    const [main, ...preParts] = value.split('-')
    const numbers = main.split('.').map((part) => Number.parseInt(part, 10))
    if (numbers.some((num) => Number.isNaN(num))) return null
    return { numbers, pre: preParts.join('-') }
  }

  const parsedLeft = split(cleanLeft)
  const parsedRight = split(cleanRight)
  if (!parsedLeft || !parsedRight) return null

  const maxLen = Math.max(parsedLeft.numbers.length, parsedRight.numbers.length)
  for (let i = 0; i < maxLen; i++) {
    const l = parsedLeft.numbers[i] ?? 0
    const r = parsedRight.numbers[i] ?? 0
    if (l !== r) return l > r ? 1 : -1
  }

  if (!parsedLeft.pre && !parsedRight.pre) return 0
  if (!parsedLeft.pre) return 1
  if (!parsedRight.pre) return -1
  if (parsedLeft.pre === parsedRight.pre) return 0
  return parsedLeft.pre > parsedRight.pre ? 1 : -1
}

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
