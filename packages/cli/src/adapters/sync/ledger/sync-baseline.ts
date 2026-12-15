import type { LocalRisk, Resource } from '@agentweave/protocol'
import { semanticTreeFingerprint } from '../../canonical-fingerprint.js'
import { fingerprint } from '../../files.js'
import { mcpConfigForComparison } from '../../../central/resource.js'
import type { SyncBaselines } from '../../types.js'

export function legacyPluginHash(resource: Resource): string {
  return fingerprint({ files: resource.files, modes: resource.modes ?? {} })
}

export function syncHash(resource: Resource): string {
  if (resource.kind === 'instructions') return fingerprint(resource.text)
  if (resource.kind === 'mcp')
    return fingerprint(mcpConfigForComparison(resource.config))
  if (resource.kind === 'plugin') {
    return semanticTreeFingerprint({
      files: resource.files,
      modes: resource.modes ?? {},
    })
  }
  return fingerprint({ files: resource.files, modes: resource.modes ?? {} })
}

export function matchesSyncHash(
  storedHash: string | undefined,
  resource: Resource,
): boolean {
  if (!storedHash) return false
  if (storedHash === syncHash(resource)) return true
  return resource.kind === 'plugin' && storedHash === legacyPluginHash(resource)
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
  legacyBefore?: string,
  legacyCentral?: string,
): LocalRisk | undefined {
  if (!base) {
    if (!before) return undefined
    return central ? 'unverified' : 'local-only'
  }
  if (base.local === before || (legacyBefore && base.local === legacyBefore)) {
    return undefined
  }
  const centralMatches =
    base.central === central ||
    Boolean(legacyCentral && base.central === legacyCentral)
  return centralMatches ? 'local-modified' : 'both-modified'
}
