import {
  applySync,
  inspectSyncPlan,
  listTargets,
  scanTargets,
} from '../adapters/index.js'
import { detectCrossOsMcpPath } from '../adapters/mcp/mcp-compat.js'
import { applyPrune, previewPrune } from '../adapters/prune/index.js'
import type { createRepository } from '../central/index.js'
import { updateSyncBindings } from './bundle.js'
import { recordBaselines, type Settings } from './helpers.js'

export function createRemoteBridge(params: {
  home: string
  repositoryRoot: string
  repository: ReturnType<typeof createRepository>
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
}) {
  const { home, repositoryRoot, repository, readSettings, saveSettings } =
    params

  async function distributeAll() {
    const detected = (await listTargets({ home, repositoryRoot })).filter(
      (target) => target.detected,
    )
    if (!detected.length) {
      return { appliedTargets: [], changes: 0, skipped: true }
    }
    const resources = await repository.list()
    const crossOsMcpKeys = new Set<string>()
    for (const r of resources) {
      if (r.kind === 'mcp' && detectCrossOsMcpPath(r)) {
        crossOsMcpKeys.add(`mcp:${r.id}`)
      } else if (r.kind === 'plugin') {
        for (const c of r.components ?? []) {
          if (c.kind === 'mcp' && detectCrossOsMcpPath(c)) {
            crossOsMcpKeys.add(`mcp:${c.id}`)
          }
        }
      }
    }
    const settings = await readSettings()
    const appliedTargets: string[] = []
    const warnings = new Set<string>()
    let changes = 0
    for (const target of detected) {
      const kinds = target.deliveryKinds ?? target.kinds
      const { plan, skipped } = await inspectSyncPlan({
        home,
        repositoryRoot,
        targetId: target.id,
        kinds,
        baselines: settings.baselines,
        resources,
      })
      for (const [key, reason] of Object.entries(skipped ?? {})) {
        if (crossOsMcpKeys.has(key)) warnings.add(reason)
      }
      if (!plan.changes.length && !plan.tracking) continue
      const applied = await applySync({
        home,
        repositoryRoot,
        targetId: target.id,
        kinds,
        baselines: settings.baselines,
        recordBaselines: recordBaselines(settings),
        resources,
        revision: plan.revision,
      })
      await updateSyncBindings({
        home,
        repositoryRoot,
        targetId: target.id,
        resources,
        plan: applied,
        settings,
      })
      appliedTargets.push(target.id)
      changes += applied.changes.length
    }
    if (appliedTargets.length) {
      await saveSettings(settings)
    }
    return {
      appliedTargets,
      changes,
      skipped: false,
      ...(warnings.size ? { warnings: [...warnings] } : {}),
    }
  }

  async function pruneResources(keys: string[], targetIds?: string[]) {
    if (!keys.length) return 0
    const resources = await repository.list()
    const plan = await previewPrune({
      home,
      repositoryRoot,
      resources,
      ...(targetIds?.length ? { targetIds } : { allTargets: true }),
      keys,
    })
    if (!plan.items.length) return 0
    const result = await applyPrune({
      home,
      repositoryRoot,
      resources,
      ...(targetIds?.length ? { targetIds } : { allTargets: true }),
      keys,
      revision: plan.revision,
    })
    return result.removed.length
  }

  async function listDetectedTargetContext() {
    const detected = (await listTargets({ home, repositoryRoot })).filter(
      (target) => target.detected,
    )
    return {
      targetIds: detected.map((t) => t.id),
      sharedConsumerIds: detected
        .filter((t) => t.usesSharedSkills)
        .map((t) => t.id),
    }
  }

  async function scanLocalExisting() {
    const scanned = await scanTargets({ home, repositoryRoot })
    const keys = [
      ...new Set([
        ...scanned.candidates
          .filter(
            (c) =>
              !c.builtin &&
              c.managedBy !== 'builtin' &&
              c.managedBy !== 'account',
          )
          .map((c) => `${c.resource.kind}:${c.resource.id}`),
        ...scanned.issues
          .filter(
            (i) =>
              !i.builtin &&
              i.managedBy !== 'builtin' &&
              i.managedBy !== 'account' &&
              i.name,
          )
          .map((i) => `${i.kind}:${i.name}`),
      ]),
    ].sort()
    return { count: keys.length, keys }
  }

  return {
    distributeAll,
    pruneResources,
    listDetectedTargetContext,
    scanLocalExisting,
  }
}
