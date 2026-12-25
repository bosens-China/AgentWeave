import {
  cleanupVerifiedResidualsQuietly,
  removeManagedCodexAgents,
  underSyncLock,
} from '@agentweave/protocol/node'
import {
  SUPPORTED_INSTALL_STEP_TYPES,
  type BuildInstallMethod,
  type BuildInstallStep,
  type BuildManifest,
  type BuildTargetSummary,
  type OperationProgressReporter,
  type SkillShadowConflict,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveBuiltinTargetRoot, resolveSafeSubpath } from './detect.js'
import { cleanupStaleDistributionLedger } from './distribution-ledger.js'
import { executeInstallStep } from './execute-step.js'
import { describeFailure, type InstallFailure } from './install-outcome.js'
import { cleanupStaleInstructionBlocks } from './instruction-steps.js'
import { detectSkillShadowConflicts } from './skill-conflicts.js'
import { computeSnapshotIntegrity, readLocalTreeSafe } from './snapshot.js'

export type InstalledTargetOutcome = {
  targetId: string
  targetName: string
  pluginName: string
  method: BuildInstallMethod
  paths: string[]
  warnings: string[]
  skillConflicts?: SkillShadowConflict[]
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
  onProgress?: OperationProgressReporter
}

export type InstallFromManifestResult = {
  plugins: string[]
  dryRun: boolean
  results: InstalledTargetOutcome[]
  failures?: InstallFailure[]
  cleanupPending?: boolean
}

function describeStepAction(step: BuildInstallStep): string {
  switch (step.type) {
    case 'native-cli':
      return `调用 ${step.cli} 原生插件 CLI`
    case 'copy-dir':
      return '写入插件目录'
    case 'copy-files':
      return '写入受管文件'
    case 'copy-skills':
      return '写入 Skills'
    case 'merge-json':
      return '合并 JSON 配置'
    case 'register-json-array':
      return '注册插件入口'
    case 'upsert-instruction-block':
      return '更新全局规则区块'
  }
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
  const onProgress = options.onProgress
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
  const total = matchedSummaries.length

  for (const [index, entry] of matchedSummaries.entries()) {
    const current = index + 1
    const pluginName = entry.pluginName ?? options.manifest.pluginName
    const targetName = entry.install?.targetName ?? entry.targetId
    const startedAt = Date.now()
    try {
      const plan = entry.install
      if (!plan) {
        throw new Error(
          `构建清单缺少目标「${entry.targetId}」的声明式安装元数据（install），请使用新版 @agentweave/core 重新构建`,
        )
      }
      if (!plan.supported) {
        if (supportedTargetIds.has(entry.targetId)) {
          onProgress?.({
            phase: 'target',
            status: 'skip',
            message: `跳过 ${plan.targetName} · ${pluginName}（无该平台产物）`,
            targetId: entry.targetId,
            targetName: plan.targetName,
            current,
            total,
          })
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

      onProgress?.({
        phase: 'target',
        status: 'start',
        message: `${dryRun ? '正在预览' : '正在安装'} ${plan.targetName} · ${pluginName}`,
        targetId: entry.targetId,
        targetName: plan.targetName,
        current,
        total,
      })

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
      const hasCopyFilesStep = plan.steps.some(
        (step) => step.type === 'copy-files',
      )
      const piMcpServers =
        entry.targetId === 'pi'
          ? [
              ...new Set(
                plan.steps.flatMap((step) =>
                  step.type === 'merge-json' &&
                  (step.path === '~/.pi/agent/mcp.json' ||
                    step.path === '{{piRoot}}/mcp.json')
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
        onProgress?.({
          phase: 'step',
          status: 'update',
          message: `${dryRun ? '正在预览' : '正在安装'} ${plan.targetName} · ${pluginName}（${describeStepAction(step)}）`,
          targetId: entry.targetId,
          targetName: plan.targetName,
          current,
          total,
        })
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

      // Upgrade cleanup: if Codex no longer ships agents via copy-files, clean any stale managed .toml files.
      if (entry.targetId === 'codex' && !hasCopyFilesStep) {
        const codexRoot = await resolveBuiltinTargetRoot('codex', home)
        const cleanedAgents = await removeManagedCodexAgents(
          join(codexRoot, 'agents'),
          pluginName,
          dryRun,
        )
        for (const p of cleanedAgents.paths) {
          if (!paths.includes(p)) paths.push(p)
        }
        warnings.push(...cleanedAgents.warnings)
      }

      // Clean stale management-CLI distribution ledger entry after standalone install/upgrade.
      if (!dryRun) {
        await cleanupStaleDistributionLedger({
          home,
          targetId: entry.targetId,
          pluginName,
          installedPaths: paths,
        })
      }

      // Detect shadow conflicts between plugin skills and loose skills in shared/private directories.
      const shadowCheck = await detectSkillShadowConflicts({
        builtDir,
        targetId: entry.targetId,
        targetName: plan.targetName,
        pluginName,
        home,
        installedPaths: paths,
        planRoot: plan.root,
      })
      warnings.push(...shadowCheck.warnings)

      installedPlugins.add(pluginName)
      results.push({
        targetId: entry.targetId,
        targetName: plan.targetName,
        pluginName,
        method: plan.method,
        paths,
        warnings,
        ...(shadowCheck.conflicts.length && {
          skillConflicts: shadowCheck.conflicts,
        }),
        filesWritten,
        ...(targetCleanupPending && { cleanupPending: true }),
      })

      onProgress?.({
        phase: 'target',
        status: 'success',
        message: `${dryRun ? '已预览' : '已安装'} ${plan.targetName} · ${pluginName}`,
        targetId: entry.targetId,
        targetName: plan.targetName,
        current,
        total,
        durationMs: Date.now() - startedAt,
      })
    } catch (error) {
      onProgress?.({
        phase: 'target',
        status: 'error',
        message: `${dryRun ? '预览失败' : '安装失败'} ${targetName} · ${pluginName}`,
        targetId: entry.targetId,
        targetName,
        current,
        total,
        durationMs: Date.now() - startedAt,
      })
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
