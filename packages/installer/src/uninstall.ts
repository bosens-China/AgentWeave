import { INSTALLER_ADAPTERS, resolveInstallerAdapter } from './adapters.js'
import {
  assertSafePluginName,
  cleanupVerifiedResidualsQuietly,
  underSyncLock,
} from '@agentweave/protocol/node'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

export type UninstalledTargetOutcome = {
  targetId: string
  targetName: string
  pluginName: string
  found: boolean
  paths: string[]
  removedItems: string[]
  warnings: string[]
}

export type UninstallPluginOptions = {
  pluginName: string
  targets?: string[]
  home?: string
  dryRun?: boolean
}

export type UninstallPluginResult = {
  pluginName: string
  dryRun: boolean
  results: UninstalledTargetOutcome[]
}

export async function inspectInstalledPluginTargets(options: {
  pluginName: string
  targets?: string[]
  home?: string
}): Promise<UninstalledTargetOutcome[]> {
  const safeName = assertSafePluginName(options.pluginName)
  const home = resolve(options.home ?? homedir())
  const selectedAdapters = options.targets?.length
    ? [...new Set(options.targets.map((t) => t.trim()).filter(Boolean))].map(
        (id) => {
          const adapter = resolveInstallerAdapter(id)
          if (!adapter) {
            const available = INSTALLER_ADAPTERS.map((item) => item.id).join(
              '、',
            )
            throw new Error(
              `未知或不支持卸载的目标平台「${id}」（支持：${available}）`,
            )
          }
          return adapter
        },
      )
    : INSTALLER_ADAPTERS

  const outcomes: UninstalledTargetOutcome[] = []
  for (const adapter of selectedAdapters) {
    const result = await adapter.uninstall({
      pluginName: safeName,
      home,
      dryRun: true,
      mode: 'inspect',
    })
    outcomes.push({
      targetId: adapter.id,
      targetName: adapter.name,
      pluginName: safeName,
      found: result.found,
      paths: result.paths,
      removedItems: result.removedItems,
      warnings: result.warnings,
    })
  }
  return outcomes
}

export async function uninstallPlugin(
  options: UninstallPluginOptions,
): Promise<UninstallPluginResult> {
  const safeName = assertSafePluginName(options.pluginName)
  const home = resolve(options.home ?? homedir())
  const dryRun = options.dryRun === true

  const run = async () => {
    const targetIds = options.targets?.length
      ? [...new Set(options.targets.map((t) => t.trim()).filter(Boolean))]
      : (
          await inspectInstalledPluginTargets({
            pluginName: safeName,
            home,
          })
        )
          .filter((item) => item.found)
          .map((item) => item.targetId)

    const results: UninstalledTargetOutcome[] = []
    for (const id of targetIds) {
      const adapter = resolveInstallerAdapter(id)
      if (!adapter) {
        const available = INSTALLER_ADAPTERS.map((item) => item.id).join('、')
        throw new Error(
          `未知或不支持卸载的目标平台「${id}」（支持：${available}）`,
        )
      }
      const outcome = await adapter.uninstall({
        pluginName: safeName,
        home,
        dryRun,
        mode: 'uninstall',
      })
      results.push({
        targetId: adapter.id,
        targetName: adapter.name,
        pluginName: safeName,
        found: outcome.found,
        paths: outcome.paths,
        removedItems: outcome.removedItems,
        warnings: outcome.warnings,
      })
    }

    if (!dryRun) {
      await cleanupVerifiedResidualsQuietly(home)
    }

    return {
      pluginName: safeName,
      dryRun,
      results,
    }
  }
  return dryRun ? run() : underSyncLock(home, run)
}
