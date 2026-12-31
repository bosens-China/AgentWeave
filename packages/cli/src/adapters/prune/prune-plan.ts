import type {
  PruneItem,
  PruneSkippedItem,
  ResourceKind,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readCodexBuiltinMcps } from '../builtin/codex-builtin-mcp.js'
import {
  EMPTY_SYNC_POLICY,
  evaluateTargetPolicy,
  isResourceAllowedForTarget,
  isSharedSkillSplit,
  readSyncPolicy,
} from '../../central/sync-policy.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { actualPath, fingerprint } from '../files.js'
import { isSharedPoolConsumer } from '../shared-paths.js'
import { openComponentLedger } from '../sync/ledger/component-ledger.js'
import { resolveTargets, targetFor, UNIVERSAL_SKILLS_REL } from '../targets.js'
import type { NativeTarget } from '../types.js'
import {
  planPruneSharedSkills,
  planPruneTargetSkills,
  type SurvivingPluginSkill,
} from './prune-skills.js'
import {
  planPruneTargetInstructions,
  planPruneTargetMcps,
  planPruneTargetPlugins,
} from './prune-target.js'
import type {
  BuiltPrunePlan,
  PruneAction,
  PruneOptions,
} from './prune-types.js'

const ALL_KINDS: ResourceKind[] = ['plugin', 'mcp', 'skill', 'instructions']

export async function buildPrunePlan(
  options: PruneOptions,
): Promise<BuiltPrunePlan> {
  const home = resolve(options.home ?? homedir())
  const targets = await resolveTargets({
    home,
    repositoryRoot: options.repositoryRoot,
  })
  const detected = targets.filter((t) => t.detected)
  const selected = options.targetIds?.length
    ? [...new Set(options.targetIds)].map((id) => {
        const found = targetFor(targets, id)
        if (!found.detected) throw new Error(`未检测到 Agent：${id}`)
        return found
      })
    : detected

  const kindSet = new Set<ResourceKind>(
    options.kinds?.length ? options.kinds : ALL_KINDS,
  )
  const keySet = options.keys?.length
    ? new Set(options.keys.map((k) => k.toLowerCase()))
    : null
  const matchesFilter = (kind: ResourceKind, key: string, altKey?: string) => {
    if (!kindSet.has(kind)) return false
    if (!keySet) return true
    return (
      keySet.has(key.toLowerCase()) ||
      Boolean(altKey && keySet.has(altKey.toLowerCase()))
    )
  }

  const sharedRoot = await actualPath(join(home, UNIVERSAL_SKILLS_REL))
  const allSharedConsumers: NativeTarget[] = []
  for (const t of detected) {
    if (await isSharedPoolConsumer(t, sharedRoot)) allSharedConsumers.push(t)
  }
  const selectedIds = new Set(selected.map((t) => t.id))
  const coversAllSharedConsumers =
    allSharedConsumers.length > 0 &&
    allSharedConsumers.every((t) => selectedIds.has(t.id))
  const unifiedSharedPool = Boolean(
    options.allTargets || coversAllSharedConsumers,
  )
  const allowSharedPoolPrune = Boolean(options.cleanShared || unifiedSharedPool)

  const builtins = await readCodexBuiltinMcps(home)
  const syncPolicy =
    options.syncPolicy ??
    (options.repositoryRoot
      ? await readSyncPolicy(options.repositoryRoot)
      : EMPTY_SYNC_POLICY)
  const sharedConsumerIds = allSharedConsumers.map((t) => t.id)
  const allCentralPlugins = options.resources.filter((r) => r.kind === 'plugin')
  const allCentralSkills = options.resources.filter((r) => r.kind === 'skill')
  const allCentralMcps = options.resources.filter((r) => r.kind === 'mcp')

  const items: PruneItem[] = []
  const skipped: PruneSkippedItem[] = []
  const warnings: string[] = []
  const actions: PruneAction[] = []
  const allSurvivingPluginSkills: SurvivingPluginSkill[] = []
  const requestedPluginIds = new Set<string>(
    keySet
      ? [...keySet]
          .filter((k) => k.startsWith('plugin:') && !k.includes('/'))
          .map((k) => k.slice('plugin:'.length))
      : [],
  )
  const unpackedSharedSkillKeys = new Set<string>()

  for (const target of selected) {
    const supportsNativePlugin = Boolean(
      target.plugin || hasRuntimePluginDriver(target.pluginDriver),
    )
    const {
      excludedPluginIds,
      excludedMcpIds,
      excludedSkillIds,
      splitSkillIds,
      instructionsAllowed,
    } = evaluateTargetPolicy({
      policy: syncPolicy,
      targetId: target.id,
      resources: options.resources,
      sharedConsumerIds,
      unpackPluginMcps: !target.plugin,
    })
    const allowedPlugins = allCentralPlugins.filter((r) =>
      isResourceAllowedForTarget(syncPolicy, target.id, r),
    )
    const allowedPluginIds = new Set(
      allowedPlugins.map((r) => r.id.toLowerCase()),
    )
    const allowedMcps = new Set(
      allCentralMcps
        .filter((r) => isResourceAllowedForTarget(syncPolicy, target.id, r))
        .map((r) => r.id),
    )
    const allowedSkills = new Set(
      allCentralSkills
        .filter((r) => isResourceAllowedForTarget(syncPolicy, target.id, r))
        .map((r) => r.id.toLowerCase()),
    )
    const { builtinPlugins, prunedPluginIds, survivingPluginSkills } =
      await planPruneTargetPlugins({
        home,
        target,
        centralPluginIds: allowedPluginIds,
        excludedPluginIds,
        matchesFilter,
        items,
        skipped,
        actions,
        warnings,
        allSurvivingPluginSkills,
      })

    const requestedRemovedPlugins = new Set(
      [...requestedPluginIds].filter((id) => !allowedPluginIds.has(id)),
    )
    const unpackedKeysForTarget = new Set<string>()
    let targetLedger:
      | Awaited<ReturnType<typeof openComponentLedger>>
      | undefined
    const readLedger = async () =>
      (targetLedger ??= await openComponentLedger(home, target.id))

    if (
      requestedRemovedPlugins.size &&
      (!target.plugin || !supportsNativePlugin)
    ) {
      for (const p of allCentralPlugins) {
        if (!requestedRemovedPlugins.has(p.id.toLowerCase())) continue
        for (const c of p.components ?? []) {
          if (c.kind === 'mcp' && !target.plugin) {
            unpackedKeysForTarget.add(`mcp:${c.id.toLowerCase()}`)
          } else if (c.kind === 'skill' && !supportsNativePlugin) {
            const sk = `skill:${c.id.toLowerCase()}`
            unpackedKeysForTarget.add(sk)
            if (sharedConsumerIds.includes(target.id)) {
              unpackedSharedSkillKeys.add(sk)
            }
          }
        }
      }
      const ledger = await readLedger()
      const ownerNames = new Set(requestedRemovedPlugins)
      for (const [recKey, rec] of ledger.records) {
        const lower = recKey.toLowerCase()
        const pid = lower.startsWith('plugin:')
          ? lower.slice('plugin:'.length)
          : lower.startsWith('instructions:plugin:')
            ? lower.slice('instructions:plugin:'.length)
            : undefined
        if (pid && requestedRemovedPlugins.has(pid)) {
          for (const owner of rec.owners) ownerNames.add(owner.toLowerCase())
        }
      }
      for (const [recKey, rec] of ledger.records) {
        const lower = recKey.toLowerCase()
        if (!rec.owners.some((o) => ownerNames.has(o.toLowerCase()))) continue
        if (lower.startsWith('mcp:') && !target.plugin) {
          unpackedKeysForTarget.add(lower)
        } else if (lower.startsWith('skill:') && !supportsNativePlugin) {
          unpackedKeysForTarget.add(lower)
          if (sharedConsumerIds.includes(target.id)) {
            unpackedSharedSkillKeys.add(lower)
          }
        }
      }
    }

    const targetMatchesFilter = (
      kind: ResourceKind,
      key: string,
      altKey?: string,
    ) =>
      matchesFilter(kind, key, altKey) ||
      Boolean(
        kindSet.has(kind) &&
        keySet &&
        unpackedKeysForTarget.has(key.toLowerCase()),
      )

    if (kindSet.has('mcp')) {
      await planPruneTargetMcps({
        target,
        centralMcps: allowedMcps,
        excludedMcpIds,
        centralPlugins: allowedPlugins,
        builtins,
        builtinPlugins,
        matchesFilter: targetMatchesFilter,
        items,
        skipped,
        actions,
        warnings,
      })
    }

    if (kindSet.has('skill')) {
      const expectedSkills = new Set(allowedSkills)
      if (!supportsNativePlugin) {
        for (const p of allowedPlugins) {
          for (const c of p.components ?? []) {
            if (c.kind === 'skill') expectedSkills.add(c.id.toLowerCase())
          }
        }
      }
      await planPruneTargetSkills({
        target,
        sharedRoot,
        expectedSkills,
        centralSkills: allowedSkills,
        excludedSkillIds,
        splitSkillIds,
        survivingPluginSkills,
        matchesFilter: targetMatchesFilter,
        items,
        actions,
        warnings,
      })
    }

    if (kindSet.has('instructions')) {
      const effectivePrunedPluginIds = new Set(prunedPluginIds)
      if (!target.plugin) {
        for (const id of excludedPluginIds) {
          if (
            !builtinPlugins.has(id) &&
            matchesFilter('plugin', `plugin:${id}`)
          ) {
            effectivePrunedPluginIds.add(id)
          }
        }
        for (const id of requestedRemovedPlugins) {
          if (!builtinPlugins.has(id)) effectivePrunedPluginIds.add(id)
        }
        if (!supportsNativePlugin && !keySet) {
          const ledger = await readLedger()
          for (const [recKey, rec] of ledger.records) {
            if (
              rec.detached &&
              recKey.toLowerCase().startsWith('instructions:plugin:')
            ) {
              const id = recKey
                .slice('instructions:plugin:'.length)
                .toLowerCase()
              if (!allowedPluginIds.has(id) && !builtinPlugins.has(id)) {
                effectivePrunedPluginIds.add(id)
              }
            }
          }
        }
      }
      await planPruneTargetInstructions({
        home,
        repositoryRoot: options.repositoryRoot,
        target,
        prunedPluginIds: effectivePrunedPluginIds,
        instructionsAllowed,
        matchesFilter,
        items,
        actions,
      })
    }
  }

  if (kindSet.has('skill')) {
    const selectedSharedConsumers = allSharedConsumers.filter((t) =>
      selectedIds.has(t.id),
    )
    const expectedSharedSkills = new Set<string>()
    const excludedSharedSkillIds = new Set<string>()
    for (const s of allCentralSkills) {
      const lower = s.id.toLowerCase()
      if (isSharedSkillSplit(syncPolicy, sharedConsumerIds, s.id)) {
        excludedSharedSkillIds.add(lower)
      } else {
        expectedSharedSkills.add(lower)
      }
    }
    for (const consumer of allSharedConsumers) {
      if (consumer.plugin || hasRuntimePluginDriver(consumer.pluginDriver)) {
        continue
      }
      for (const p of allCentralPlugins) {
        if (!isResourceAllowedForTarget(syncPolicy, consumer.id, p)) continue
        for (const c of p.components ?? []) {
          if (c.kind === 'skill') expectedSharedSkills.add(c.id.toLowerCase())
        }
      }
    }
    await planPruneSharedSkills({
      home,
      selectedSharedConsumers,
      allowSharedPoolPrune,
      centralSkills: expectedSharedSkills,
      excludedSharedSkillIds,
      allSurvivingPluginSkills,
      matchesFilter: (kind, key) =>
        matchesFilter(kind, key) ||
        Boolean(
          kindSet.has(kind) &&
          keySet &&
          unpackedSharedSkillKeys.has(key.toLowerCase()),
        ),
      items,
      skipped,
      actions,
      warnings,
    })
  }

  const targetList = selected.map((t) => t.id)
  const uniqueWarnings = [...new Set(warnings)]
  const revision = fingerprint({
    home,
    targets: targetList,
    unifiedSharedPool,
    items,
    skipped,
  })

  return {
    home,
    repositoryRoot: options.repositoryRoot,
    output: {
      dryRun: true,
      targets: targetList,
      unifiedSharedPool,
      items,
      skipped,
      warnings: uniqueWarnings,
      revision,
    },
    actions,
  }
}
