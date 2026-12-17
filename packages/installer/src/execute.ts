import {
  cleanupVerifiedResidualsQuietly,
  underSyncLock,
} from '@agentweave/protocol/node'
import {
  SUPPORTED_INSTALL_STEP_TYPES,
  type BuildInstallMethod,
  type BuildManifest,
  type BuildTargetSummary,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { resolveSafeSubpath } from './detect.js'
import { executeInstallStep } from './execute-step.js'
import { describeFailure, type InstallFailure } from './install-outcome.js'
import { cleanupStaleInstructionBlocks } from './instruction-steps.js'
import { computeSnapshotIntegrity, readLocalTreeSafe } from './snapshot.js'

export type InstalledTargetOutcome = {
  targetId: string
  targetName: string
  pluginName: string
  method: BuildInstallMethod
  paths: string[]
  warnings: string[]
  filesWritten: number
  cleanupPending?: boolean
}

export type InstallFromManifestOptions = {
  buildDir: string
  manifest: BuildManifest
  targets: string[]
  plugins?: string[]
  home?: string
  dryRun?: boolean
  collectFailures?: boolean
}

export type InstallFromManifestResult = {
  plugins: string[]
  dryRun: boolean
  results: InstalledTargetOutcome[]
  failures?: InstallFailure[]
  cleanupPending?: boolean
}

export async function installFromBuildManifest(
  options: InstallFromManifestOptions,
): Promise<InstallFromManifestResult> {
  const run = () => executeManifest(options)
  return options.dryRun
    ? run()
    : underSyncLock(resolve(options.home ?? homedir()), run)
}

async function executeManifest(
  options: InstallFromManifestOptions,
): Promise<InstallFromManifestResult> {
  const failures: InstallFailure[] = []
  const absBuildDir = resolve(options.buildDir)
  const home = resolve(options.home ?? homedir())
  const dryRun = options.dryRun === true
  const targetIds = [
    ...new Set(options.targets.map((t) => t.trim()).filter(Boolean)),
  ]
  if (!targetIds.length) {
    throw new Error('请至少选择一个要安装的目标平台')
  }

  const pluginFilter = options.plugins?.length
    ? new Set(options.plugins.map((p) => p.trim()).filter(Boolean))
    : null

  const availableTargets = new Set(
    options.manifest.targets.map((t) => t.targetId),
  )
  for (const id of targetIds) {
    if (!availableTargets.has(id)) {
      throw new Error(
        `构建产物中不包含目标平台「${id}」（可选：${[...availableTargets].join('、')}）`,
      )
    }
  }

  const matchedSummaries: BuildTargetSummary[] =
    options.manifest.targets.filter((entry) => {
      if (!targetIds.includes(entry.targetId)) return false
      if (!pluginFilter) return true
      const name = entry.pluginName ?? options.manifest.pluginName
      return pluginFilter.has(name)
    })

  if (!matchedSummaries.length) {
    throw new Error('按指定的平台与插件筛选后没有可安装的构建产物')
  }

  const results: InstalledTargetOutcome[] = []
  const installedPlugins = new Set<string>()
  const supportedTargetIds = new Set(
    matchedSummaries
      .filter((entry) => entry.install?.supported === true)
      .map((entry) => entry.targetId),
  )

  for (const entry of matchedSummaries) {
    const pluginName = entry.pluginName ?? options.manifest.pluginName
    try {
      const plan = entry.install
      if (!plan) {
        throw new Error(
          `构建清单缺少目标「${entry.targetId}」的声明式安装元数据（install），请使用新版 @agentweave/core 重新构建`,
        )
      }
      if (!plan.supported) {
        if (supportedTargetIds.has(entry.targetId)) {
          continue
        }
        throw new Error(
          `目标「${plan.targetName} (${entry.targetId})」不支持独立安装器消费：${plan.unsupportedReason ?? '未提供声明式安装步骤'}`,
        )
      }

      for (const step of plan.steps) {
        const stepType = (step as { type?: unknown }).type
        if (
          typeof stepType !== 'string' ||
          !(SUPPORTED_INSTALL_STEP_TYPES as readonly string[]).includes(
            stepType,
          )
        ) {
          throw new Error(
            `目标「${plan.targetName} (${entry.targetId})」包含不支持的安装步骤类型「${String(stepType)}」，请运行 npx @agentweave/install@latest 升级安装器后重试`,
          )
        }
      }

      const builtDir = resolveSafeSubpath(
        absBuildDir,
        entry.dir,
        `target(${entry.targetId}).dir`,
      )
      if (entry.integrity) {
        const builtSnapshot = await readLocalTreeSafe(builtDir)
        const actualIntegrity = computeSnapshotIntegrity(builtSnapshot.files)
        if (actualIntegrity !== entry.integrity) {
          throw new Error(
            `目标「${plan.targetName} (${entry.targetId})」构建产物完整性校验失败（${entry.dir} 与 agentweave-build.json 记录不一致），请使用 @agentweave/core 重新完整构建`,
          )
        }
      }
      const hasRuleBlockStep = plan.steps.some(
        (step) => step.type === 'upsert-instruction-block',
      )
      const piMcpServers =
        entry.targetId === 'pi'
          ? [
              ...new Set(
                plan.steps.flatMap((step) =>
                  step.type === 'merge-json' &&
                  step.path === '~/.pi/agent/mcp.json'
                    ? Object.keys(step.entries)
                    : [],
                ),
              ),
            ].sort()
          : undefined
      const hasPiMcpMergeStep = Boolean(piMcpServers?.length)
      const paths: string[] = []
      const warnings = entry.warnings.filter((warning) => {
        if (hasRuleBlockStep && warning.endsWith('将在安装时写入全局规则区块'))
          return false
        if (
          hasPiMcpMergeStep &&
          warning.endsWith('同步时将自动拆包写入 ~/.pi/agent/mcp.json')
        )
          return false
        return true
      })
      let filesWritten = 0
      let targetCleanupPending = false

      for (const step of plan.steps) {
        const stepOutcome = await executeInstallStep({
          step,
          targetId: entry.targetId,
          targetName: plan.targetName,
          home,
          pluginName,
          builtDir,
          dryRun,
          piMcpServers,
        })
        paths.push(...stepOutcome.paths)
        warnings.push(...stepOutcome.warnings)
        filesWritten += stepOutcome.filesWritten
        if (stepOutcome.cleanupPending) targetCleanupPending = true
      }

      // Upgrade cleanup: if this target no longer writes a managed rule block,
      // remove any stale <!-- agentweave:<pluginName>:start/end --> block left by an earlier version.
      if (!hasRuleBlockStep) {
        const cleaned = await cleanupStaleInstructionBlocks({
          targetId: entry.targetId,
          home,
          pluginName,
          dryRun,
        })
        for (const p of cleaned.paths) {
          if (!paths.includes(p)) paths.push(p)
        }
        warnings.push(...cleaned.warnings)
      }

      installedPlugins.add(pluginName)
      results.push({
        targetId: entry.targetId,
        targetName: plan.targetName,
        pluginName,
        method: plan.method,
        paths,
        warnings,
        filesWritten,
        ...(targetCleanupPending && { cleanupPending: true }),
      })
    } catch (error) {
      if (!options.collectFailures) throw error
      failures.push(describeFailure(entry.targetId, pluginName, error))
    }
  }

  let cleanupPending = results.some((item) => item.cleanupPending)
  if (!dryRun && results.length) {
    const quiet = await cleanupVerifiedResidualsQuietly(home)
    if (quiet && quiet.busyCount > 0) cleanupPending = true
  }

  return {
    ...(failures.length && { failures }),
    ...(cleanupPending && { cleanupPending: true }),
    plugins: [...installedPlugins],
    dryRun,
    results,
  }
}
