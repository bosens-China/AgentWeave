import type {
  PruneItem,
  PruneSkippedItem,
  ResourceKind,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readCodexBuiltinMcps } from '../builtin/codex-builtin-mcp.js'
import { hasRuntimePluginDriver } from '../external/external.js'
import { actualPath, fingerprint } from '../files.js'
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
import type { BuiltPrunePlan, PruneAction, PruneOptions } from './prune-types.js'

const ALL_KINDS: ResourceKind[] = ['plugin', 'mcp', 'skill', 'instructions']

async function isSharedPoolConsumer(
  target: NativeTarget,
  sharedRoot: string,
): Promise<boolean> {
  if (target.usesSharedSkills) return true
  if ((await actualPath(target.skills)) === sharedRoot) return true
  for (const dir of target.sharedSkills) {
    if ((await actualPath(dir)) === sharedRoot) return true
  }
  return false
}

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
  const matchesFilter = (
    kind: ResourceKind,
    key: string,
    altKey?: string,
  ) => {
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
  const centralPlugins = options.resources.filter((r) => r.kind === 'plugin')
  const centralPluginIds = new Set(
    centralPlugins.map((r) => r.id.toLowerCase()),
  )
  const centralSkills = new Set(
    options.resources
      .filter((r) => r.kind === 'skill')
      .map((r) => r.id.toLowerCase()),
  )
  const centralMcps = new Set(
    options.resources.filter((r) => r.kind === 'mcp').map((r) => r.id),
  )

  const items: PruneItem[] = []
  const skipped: PruneSkippedItem[] = []
  const warnings: string[] = []
  const actions: PruneAction[] = []
  const allSurvivingPluginSkills: SurvivingPluginSkill[] = []

  for (const target of selected) {
    const supportsNativePlugin = Boolean(
      target.plugin || hasRuntimePluginDriver(target.pluginDriver),
    )
    const { builtinPlugins, prunedPluginIds, survivingPluginSkills } =
      await planPruneTargetPlugins({
        home,
        target,
        centralPluginIds,
        matchesFilter,
        items,
        skipped,
        actions,
        warnings,
        allSurvivingPluginSkills,
      })

    if (kindSet.has('mcp')) {
      await planPruneTargetMcps({
        target,
        centralMcps,
        centralPlugins,
        builtins,
        builtinPlugins,
        matchesFilter,
        items,
        skipped,
        actions,
        warnings,
      })
    }

    if (kindSet.has('skill')) {
      const expectedSkills = new Set(centralSkills)
      if (!supportsNativePlugin) {
        for (const p of centralPlugins) {
          for (const c of p.components ?? []) {
            if (c.kind === 'skill') expectedSkills.add(c.id.toLowerCase())
          }
        }
      }
      await planPruneTargetSkills({
        target,
        sharedRoot,
        expectedSkills,
        centralSkills,
        survivingPluginSkills,
        matchesFilter,
        items,
        actions,
        warnings,
      })
    }

    if (kindSet.has('instructions')) {
      await planPruneTargetInstructions({
        home,
        repositoryRoot: options.repositoryRoot,
        target,
        prunedPluginIds,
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
    const expectedSharedSkills = new Set(centralSkills)
    if (
      allSharedConsumers.some(
        (t) => !(t.plugin || hasRuntimePluginDriver(t.pluginDriver)),
      )
    ) {
      for (const p of centralPlugins) {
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
      allSurvivingPluginSkills,
      matchesFilter,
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
