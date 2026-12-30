import { buildPiPackageTree, stripOwnership } from '@agentweave/adapters'
import { readPluginSource } from '@agentweave/core'
import type {
  Candidate,
  Resource,
  ResourceKind,
  Selection,
} from '@agentweave/protocol'
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode } from '../errors.js'
import { fingerprint, keyOf, object } from '../adapters/files.js'
import { matchesProjectedMcp } from '../adapters/mcp/mcp-project.js'
import { convertPlugin } from '../adapters/plugin/plugins.js'
import { resolveTargets, targetFor } from '../adapters/targets.js'
import { matching, sameContent } from '../central/resource.js'
import type { SyncBaselines } from '../adapters/types.js'
import type { LocalSnapshot } from '../local-snapshot.js'
import type { RemoteConfig } from '../remote/types.js'
export { computeSyncStatuses } from './sync-status.js'

export type LocalBinding = {
  targetId: string
  kind: ResourceKind
  name: string
  id: string
  candidateId: string
  key: string
}

export type Settings = {
  initialized: boolean
  bindings?: LocalBinding[]
  baselines?: SyncBaselines
  localSnapshot?: LocalSnapshot
  remote?: RemoteConfig
}

export const recordBaselines =
  (settings: Settings) =>
  (updates: Record<string, SyncBaselines[string] | null>) => {
    const baselines = (settings.baselines ??= {})
    for (const [slot, value] of Object.entries(updates)) {
      if (value) baselines[slot] = value
      else delete baselines[slot]
    }
  }

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message)
  }
}

export function requiredString(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim())
    throw new RequestError(`请提供有效的${label}。`)
  return value.trim()
}

export function stringList(value: unknown, label: string): string[]
export function stringList(
  value: unknown,
  label: string,
  optional: true,
): string[] | undefined
export function stringList(value: unknown, label: string, optional = false) {
  if (value === undefined && optional) return undefined
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== 'string' || !item.trim())
  ) {
    throw new RequestError(`${label}列表格式有误。`)
  }
  return [...new Set(value.map((item) => item.trim()))]
}

export function selectionsOf(value: unknown): Selection[]
export function selectionsOf(
  value: unknown,
  optional: true,
): Selection[] | undefined
export function selectionsOf(
  value: unknown,
  optional = false,
): Selection[] | undefined {
  if (value === undefined && optional) return undefined
  if (!Array.isArray(value)) throw new RequestError('导入选择格式有误。')
  return value.map((item) => {
    if (!object(item)) throw new RequestError('导入选择格式有误。')
    return {
      id: requiredString(item.id, '候选项'),
      replace: item.replace === true,
    }
  })
}

export async function readSettings(settingsPath: string): Promise<Settings> {
  try {
    const raw = JSON.parse(await readFile(settingsPath, 'utf8')) as Settings & {
      profiles?: unknown
    }
    const { profiles: _legacyProfiles, ...rest } = raw
    return rest
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { initialized: false }
    throw error
  }
}

export async function saveSettings(
  repositoryRoot: string,
  settingsPath: string,
  settings: Settings,
) {
  const temporaryPath = join(repositoryRoot, `.settings-${randomUUID()}.tmp`)
  try {
    await writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    await rename(temporaryPath, settingsPath)
  } finally {
    await rm(temporaryPath, { force: true })
  }
}

export function rememberBinding(
  settings: Settings,
  item: Candidate,
  key: string,
) {
  settings.bindings = (settings.bindings ?? []).filter(
    (b) =>
      !(
        b.targetId === item.targetId &&
        b.kind === item.resource.kind &&
        b.id === item.resource.id
      ),
  )
  settings.bindings.push({
    targetId: item.targetId,
    kind: item.resource.kind,
    name: item.resource.name,
    id: item.resource.id,
    candidateId: item.id,
    key,
  })
}

export function inboundCandidates(
  candidates: Candidate[],
  resources: Resource[],
  bindings: LocalBinding[],
  targets: Awaited<ReturnType<typeof resolveTargets>>,
) {
  return candidates.map((candidate) => {
    const current = matching(resources, candidate.resource)
    if (!current || sameContent(current, candidate.resource)) return candidate
    if (
      bindings.some(
        (binding) =>
          binding.candidateId === candidate.id &&
          binding.key === keyOf(current),
      )
    )
      return {
        ...candidate,
        resource: { ...current, tags: candidate.resource.tags },
      }
    if (current.kind === 'mcp') {
      const readerIds = candidate.readers?.length
        ? candidate.readers
        : [candidate.targetId]
      if (
        matchesProjectedMcp(current, candidate.resource, readerIds, (id) =>
          targets.find((target) => target.id === id),
        )
      )
        return {
          ...candidate,
          resource: { ...current, tags: candidate.resource.tags },
        }
      return candidate
    }
    if (current.kind !== 'plugin') return candidate
    const target = targetFor(targets, candidate.targetId)
    try {
      if (target.id === 'pi') {
        const built = buildPiPackageTree(
          { ...current, kind: 'plugin' },
          readPluginSource,
        )
        if (
          built &&
          fingerprint(built.tree) ===
            fingerprint(stripOwnership(candidate.resource))
        )
          return {
            ...candidate,
            resource: { ...current, tags: candidate.resource.tags },
          }
        return candidate
      }
      const expected = convertPlugin(current, target, [])
      const actual = { ...candidate.resource.files }
      if (
        fingerprint([expected.files, expected.modes ?? {}]) ===
        fingerprint([actual, candidate.resource.modes ?? {}])
      )
        return {
          ...candidate,
          resource: { ...current, tags: candidate.resource.tags },
        }
    } catch {
      // An unconvertible package is compared in its original format.
    }
    return candidate
  })
}

export { readResourceUpdatedAt } from './resource-time.js'
