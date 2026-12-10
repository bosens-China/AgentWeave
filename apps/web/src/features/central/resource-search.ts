import type { ResourceKind } from '@agentweave/protocol'

const CENTRAL_KINDS = new Set<ResourceKind>(['skill', 'mcp', 'plugin'])

export function validateResourceSearch(search: Record<string, unknown>) {
  return {
    kind:
      typeof search.kind === 'string' &&
      CENTRAL_KINDS.has(search.kind as ResourceKind)
        ? (search.kind as ResourceKind)
        : ('skill' as ResourceKind),
  }
}

export function validateIndexSearch(search: Record<string, unknown>) {
  return {
    kind:
      typeof search.kind === 'string' &&
      CENTRAL_KINDS.has(search.kind as ResourceKind)
        ? (search.kind as ResourceKind)
        : ('plugin' as ResourceKind),
  }
}
