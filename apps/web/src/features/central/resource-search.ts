import type { ResourceKind } from '@agentweave/protocol'
import { resourceKinds } from '../../lib/resource-kinds'

export function validateResourceSearch(search: Record<string, unknown>) {
  return {
    kind:
      typeof search.kind === 'string' &&
      Object.hasOwn(resourceKinds, search.kind)
        ? (search.kind as ResourceKind)
        : ('skill' as ResourceKind),
  }
}
