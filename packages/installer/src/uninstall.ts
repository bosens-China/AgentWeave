import type { OperationProgressReporter } from '@agentweave/protocol'
import { INSTALLER_ADAPTERS, resolveInstallerAdapter } from './adapters.js'
import {
  assertSafePluginName,
  cleanupVerifiedResidualsQuietly,
  underSyncLock,
} from '@agentweave/protocol/node'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { cleanupStaleDistributionLedger } from './distribution-ledger.js'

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
  onProgress?: OperationProgressReporter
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
  onProgress?: OperationProgressReporter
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

  const startedAt = Date.now()
  options.onProgress?.({
    phase: 'detect',
    status: 'start',
    message: `正在扫描已安装插件 ${safeName}`,
  })
  const outcomes: UninstalledTargetOutcome[] = []
  try {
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
    options.onProgress?.({
      phase: 'detect',
      status: 'success',
      message: `已扫描 ${selectedAdapters.length} 个平台`,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    options.onProgress?.({
      phase: 'detect',
      status: 'error',
      message: `扫描已安装插件 ${safeName} 失败`,
      durationMs: Date.now() - startedAt,
    })
    throw error
  }
  return outcomes
}

export async function uninstallPlugin(
  options: UninstallPluginOptions,
): Promise<UninstallPluginResult> {
  const safeName = assertSafePluginName(options.pluginName)
  const home = resolve(options.home ?? homedir())
  const dryRun = options.dryRun === true
  const onProgress = options.onProgress

  const run = async () => {
    const targetIds = options.targets?.length
      ? [...new Set(options.targets.map((t) => t.trim()).filter(Boolean))]
      : (
          await inspectInstalledPluginTargets({
            pluginName: safeName,
            home,
            onProgress,
          })
        )
          .filter((item) => item.found)
          .map((item) => item.targetId)

    const results: UninstalledTargetOutcome[] = []
    const total = targetIds.length
    for (const [index, id] of targetIds.entries()) {
      const current = index + 1
      const adapter = resolveInstallerAdapter(id)
      if (!adapter) {
        const available = INSTALLER_ADAPTERS.map((item) => item.id).join('、')
        throw new Error(
          `未知或不支持卸载的目标平台「${id}」（支持：${available}）`,
        )
      }
      const startedAt = Date.now()
      onProgress?.({
        phase: 'target',
        status: 'start',
        message: `${dryRun ? '正在预览卸载' : '正在卸载'} ${adapter.name} · ${safeName}`,
        targetId: adapter.id,
        targetName: adapter.name,
        current,
        total,
      })
      try {
        const outcome = await adapter.uninstall({
          pluginName: safeName,
          home,
          dryRun,
          mode: 'uninstall',
        })
        if (!dryRun && outcome.found) {
          await cleanupStaleDistributionLedger({
            home,
            targetId: adapter.id,
            pluginName: safeName,
            installedPaths: outcome.paths,
            forceRemove: true,
          })
        }
        results.push({
          targetId: adapter.id,
          targetName: adapter.name,
          pluginName: safeName,
          found: outcome.found,
          paths: outcome.paths,
          removedItems: outcome.removedItems,
          warnings: outcome.warnings,
        })
        onProgress?.({
          phase: 'target',
          status: outcome.found ? 'success' : 'skip',
          message: outcome.found
            ? `${dryRun ? '已预览卸载' : '已卸载'} ${adapter.name} · ${safeName}`
            : `未检测到 ${adapter.name} · ${safeName}`,
          targetId: adapter.id,
          targetName: adapter.name,
          current,
          total,
          durationMs: Date.now() - startedAt,
        })
      } catch (error) {
        onProgress?.({
          phase: 'target',
          status: 'error',
          message: `卸载失败 ${adapter.name} · ${safeName}`,
          targetId: adapter.id,
          targetName: adapter.name,
          current,
          total,
          durationMs: Date.now() - startedAt,
        })
        throw error
      }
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
