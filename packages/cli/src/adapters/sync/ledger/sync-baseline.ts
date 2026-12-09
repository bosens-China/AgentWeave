import type { LocalRisk, Resource } from '@agentweave/protocol'
import { fingerprint } from '../../files.js'
import { mcpConfigForComparison } from '../../../central/resource.js'
import type { SyncBaselines } from '../../types.js'

export function syncHash(resource: Resource): string {
  if (resource.kind === 'instructions') return fingerprint(resource.text)
  if (resource.kind === 'mcp')
    return fingerprint(mcpConfigForComparison(resource.config))
  return fingerprint({ files: resource.files, modes: resource.modes ?? {} })
}

// Instructions use one native slot even when the repository ID differs.
// Package managers may relocate a plugin on every installation.
export function baselineSlot(
  targetId: string,
  kind: Resource['kind'],
  id: string,
  path: string,
) {
  return JSON.stringify(
    kind === 'plugin'
      ? [targetId, kind, id.toLowerCase()]
      : [kind, path, kind === 'mcp' ? id : null],
  )
}

export function localRisk(
  base: SyncBaselines[string] | undefined,
  before: string | undefined,
  central: string | undefined,
): LocalRisk | undefined {
  if (!base) {
    if (!before) return undefined
    return central ? 'unverified' : 'local-only'
  }
  if (base.local === before) return undefined
  return base.central === central ? 'local-modified' : 'both-modified'
}
