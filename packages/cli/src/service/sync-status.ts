import type {
  Profile,
  Resource,
  ResourceTargetStatus,
  Target,
  TargetSyncDetail,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { matchesBuiltinMcp } from '../adapters/builtin/codex-builtin-mcp.js'
import { keyOf } from '../adapters/files.js'
import { inspectSyncPlan } from '../adapters/index.js'
import type { SyncBaselines } from '../adapters/types.js'
import {
  EMPTY_SYNC_POLICY,
  isResourceAllowedForTarget,
  readSyncPolicy,
} from '../central/sync-policy.js'
import { errorMessage } from '../errors.js'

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
  const syncPolicy = repositoryRoot
    ? await readSyncPolicy(repositoryRoot)
    : EMPTY_SYNC_POLICY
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
          if (!isResourceAllowedForTarget(syncPolicy, target.id, resource)) {
            statuses[key] = 'excluded'
            continue
          }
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
