import type {
  Candidate,
  Profile,
  Resource,
  ResourceKind,
  ResourceTargetStatus,
  Selection,
  Target,
  TargetSyncDetail,
  TargetSyncStatus,
} from '@agentweave/protocol'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { randomUUID } from 'node:crypto'
import {
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode, errorMessage } from '../errors.js'
import { fingerprint, keyOf, object } from '../adapters/files.js'
import { matchesBuiltinMcp } from '../adapters/codex-builtin-mcp.js'
import { inspectSyncPlan } from '../adapters/index.js'
import { convertPlugin } from '../adapters/plugins.js'
import { resolveTargets, targetFor } from '../adapters/targets.js'
import { matching, sameContent } from '../central/resource.js'
import type { SyncBaselines } from '../adapters/types.js'
import type { LocalSnapshot } from '../local-snapshot.js'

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
  profiles: Profile[]
  bindings?: LocalBinding[]
  baselines?: SyncBaselines
  localSnapshot?: LocalSnapshot
}

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: ContentfulStatusCode = 400,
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
    return JSON.parse(await readFile(settingsPath, 'utf8'))
  } catch (error) {
    if (errorCode(error) === 'ENOENT')
      return { initialized: false, profiles: [] }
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
    if (current.kind !== 'plugin') return candidate
    const target = targetFor(targets, candidate.targetId)
    try {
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

export async function computeSyncStatuses({
  home,
  repositoryRoot,
  targets,
  resources,
  profiles,
  baselines,
  builtinMcps = [],
}: {
  baselines?: SyncBaselines
  builtinMcps?: Resource[]
  home: string
  repositoryRoot?: string
  targets: Target[]
  resources: Resource[]
  profiles: Profile[]
}): Promise<TargetSyncStatus[]> {
  const detected = targets.filter((t) => t.detected)
  return Promise.all(
    detected.map(async (target): Promise<TargetSyncStatus> => {
      const profile = profiles.find((p) => p.targetId === target.id)
      const supportedResources = resources.filter(
        (r) =>
          (target.deliveryKinds ?? target.kinds).includes(r.kind) &&
          !matchesBuiltinMcp(r, builtinMcps),
      )
      try {
        const opts = {
          home,
          repositoryRoot,
          targetId: target.id,
          baselines,
          resources,
          builtinMcps,
        }
        const { plan, skipped } = await inspectSyncPlan({
          ...opts,
          kinds: target.deliveryKinds ?? target.kinds,
        })
        const drift =
          profile &&
          (profile.kinds.length ===
          (target.deliveryKinds ?? target.kinds).length
            ? plan
            : (await inspectSyncPlan({ ...opts, kinds: profile.kinds })).plan)
        const changesByKey = new Map<
          string,
          Partial<Record<'add' | 'overwrite', string>>
        >()
        const removedInstructions = new Set<string>()
        for (const change of plan.changes) {
          if (change.action === 'delete') {
            if (change.kind === 'instructions')
              removedInstructions.add(change.key)
            continue
          }
          const paths = changesByKey.get(change.key) ?? {}
          // The first path for an action is enough to explain the difference.
          paths[change.action] ??= change.path
          changesByKey.set(change.key, paths)
        }
        const notices = plan.notices ?? []
        const sources = (reason: 'providedByPlugin' | 'pluginConflict') =>
          Object.fromEntries(
            notices.flatMap((n) =>
              n.reason === reason ? [[n.key, n.plugins]] : [],
            ),
          )
        const providedByPlugin = sources('providedByPlugin')
        const pluginConflicts = sources('pluginConflict')
        const statuses: Record<string, ResourceTargetStatus> = {}
        const details: Record<string, TargetSyncDetail> = {}
        const errors: Record<string, string> = {}
        for (const resource of supportedResources) {
          const key = keyOf(resource)
          const added = changesByKey.get(key)?.add
          const overwritten = changesByKey.get(key)?.overwrite
          const plugins = pluginConflicts[key] ?? providedByPlugin[key] ?? []
          const detail: TargetSyncDetail = {
            ...(plan.sharedSkills?.[key] && {
              sharedPath: plan.sharedSkills[key],
            }),
            ...(overwritten
              ? { action: 'overwrite', path: overwritten }
              : added
                ? { action: 'add', path: added }
                : {}),
            ...(plugins.length > 0 && { plugins }),
          }
          if (Object.keys(detail).length > 0) details[key] = detail
          if (resource.kind === 'plugin') {
            const delivery = plan.deliveries?.find((d) => d.key === key)
            const componentIssues = delivery?.items.flatMap((item) =>
              item.reason && item.result !== 'package'
                ? [
                    {
                      key: item.key,
                      name:
                        resource.components?.find(
                          (component) => keyOf(component) === item.key,
                        )?.name ?? item.key,
                      reason: item.reason,
                    },
                  ]
                : [],
            )
            if (componentIssues?.length)
              details[key] = { ...detail, componentIssues }
            statuses[key] = delivery?.status ?? 'error'
            if (statuses[key] === 'error')
              errors[key] =
                skipped[key] ??
                delivery?.items.find((i) => i.reason)?.reason ??
                '无法交付此插件'
            continue
          }
          if (Object.hasOwn(skipped, key)) {
            statuses[key] = 'error'
            errors[key] = skipped[key]
            continue
          }
          if (pluginConflicts[key]) {
            statuses[key] = 'outdated'
            continue
          }
          statuses[key] =
            overwritten || removedInstructions.has(key)
              ? 'outdated'
              : added
                ? 'missing'
                : 'synced'
        }
        return {
          targetId: target.id,
          statuses,
          ...(Object.keys(details).length > 0 && { details }),
          extras: plan.changes.filter((c) => c.action === 'delete'),
          protected: notices.filter((n) => n.reason === 'protected'),
          providedByPlugin,
          pluginConflicts,
          ...(Object.keys(errors).length > 0 && { errors }),
          ...(drift && { drift: { targetId: target.id, ...drift } }),
        }
      } catch (error) {
        const message = errorMessage(error)
        const statuses: Record<string, ResourceTargetStatus> = {}
        for (const resource of supportedResources)
          statuses[keyOf(resource)] = 'error'
        return {
          targetId: target.id,
          statuses,
          error: message,
          ...(profile && {
            drift: {
              targetId: target.id,
              changes: [],
              warnings: [message],
              affectedTargets: [],
              revision: null,
            },
          }),
        }
      }
    }),
  )
}

async function latestTreeMtimeMs(path: string): Promise<number | undefined> {
  try {
    const info = await stat(path)
    let latest = info.mtimeMs
    if (!info.isDirectory()) return latest
    const entries = await readdir(path, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.git')) continue
      const childPath = join(path, entry.name)
      const childMtime = await latestTreeMtimeMs(childPath)
      if (childMtime !== undefined && childMtime > latest) latest = childMtime
    }
    return latest
  } catch {
    return undefined
  }
}

async function fileMtime(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    const mtimeMs = await latestTreeMtimeMs(path)
    if (mtimeMs !== undefined) return new Date(mtimeMs).toISOString()
  }
  return undefined
}

export async function readResourceUpdatedAt(
  workspacePath: string,
  resources: Resource[],
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    resources.map(async (resource): Promise<[string, string] | null> => {
      const paths =
        resource.kind === 'skill'
          ? [
              join(workspacePath, 'skills', resource.id),
              join(workspacePath, 'skills', resource.id, 'SKILL.md'),
            ]
          : resource.kind === 'plugin'
            ? [join(workspacePath, 'plugins', resource.id)]
            : resource.kind === 'instructions'
              ? [
                  join(workspacePath, 'instructions', `${resource.id}.md`),
                  join(workspacePath, 'AGENTS.md'),
                ]
              : [
                  join(workspacePath, 'mcp', `${resource.id}.json`),
                  join(workspacePath, 'config.toml'),
                ]
      const updatedAt = await fileMtime(paths)
      return updatedAt ? [keyOf(resource), updatedAt] : null
    }),
  )
  return Object.fromEntries(
    entries.filter((entry): entry is [string, string] => entry !== null),
  )
}
