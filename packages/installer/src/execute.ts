import {
  SUPPORTED_INSTALL_STEP_TYPES,
  type BuildInstallMethod,
  type BuildInstallStep,
  type BuildManifest,
  type BuildTargetSummary,
} from '@agentweave/protocol'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { resolveSafeHomePath, resolveSafeSubpath } from './detect.js'
import {
  cleanupStaleInstructionBlocks,
  executeUpsertInstructionBlockStep,
} from './instruction-steps.js'
import { isRecord, readJsonObjectOrEmpty } from './json.js'
import { executeNativeCliStep } from './native-install.js'
import {
  computeSnapshotIntegrity,
  readLocalTreeSafe,
  writeTreeFiles,
} from './snapshot.js'

function arrayEntrySource(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (isRecord(entry) && typeof entry.source === 'string') return entry.source
  return undefined
}

async function executeStep(options: {
  step: BuildInstallStep
  targetId: string
  home: string
  pluginName: string
  builtDir: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[]; filesWritten: number }> {
  const { step, targetId, home, pluginName, builtDir, dryRun } = options

  if (step.type === 'native-cli') {
    return executeNativeCliStep({
      cli: step.cli,
      home,
      pluginName,
      builtDir,
      dryRun,
    })
  }

  if (step.type === 'copy-dir') {
    const srcDir = resolveSafeSubpath(
      builtDir,
      step.from ?? '.',
      'copy-dir.from',
    )
    const destDir = await resolveSafeHomePath(
      home,
      step.to,
      pluginName,
      'copy-dir.to',
    )
    const snapshot = await readLocalTreeSafe(srcDir)
    const filesWritten = dryRun
      ? Object.keys(snapshot.files).length
      : await writeTreeFiles(destDir, snapshot)
    return { paths: [destDir], warnings: [], filesWritten }
  }

  if (step.type === 'copy-skills') {
    const srcRoot = resolveSafeSubpath(
      builtDir,
      step.from ?? 'skills',
      'copy-skills.from',
    )
    const destBase = await resolveSafeHomePath(
      home,
      step.to,
      pluginName,
      'copy-skills.to',
    )
    const entries = await readdir(srcRoot, { withFileTypes: true })
    const paths: string[] = []
    let filesWritten = 0
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      const skillSrc = join(srcRoot, entry.name)
      const snapshot = await readLocalTreeSafe(skillSrc)
      if (!Object.hasOwn(snapshot.files, 'SKILL.md')) continue
      const skillDest = await resolveSafeHomePath(
        home,
        resolveSafeSubpath(destBase, entry.name, 'copy-skills.name'),
        pluginName,
        'copy-skills.destination',
      )
      paths.push(skillDest)
      filesWritten += dryRun
        ? Object.keys(snapshot.files).length
        : await writeTreeFiles(skillDest, snapshot)
    }
    return { paths, warnings: [], filesWritten }
  }

  if (step.type === 'merge-json') {
    const targetFile = await resolveSafeHomePath(
      home,
      step.path,
      pluginName,
      'merge-json.path',
    )
    if (!dryRun) {
      const doc = await readJsonObjectOrEmpty(targetFile)
      const existing = isRecord(doc[step.key])
        ? (doc[step.key] as Record<string, unknown>)
        : {}
      doc[step.key] = { ...existing, ...step.entries }
      await mkdir(dirname(targetFile), { recursive: true })
      await writeFile(targetFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    }
    return { paths: [targetFile], warnings: [], filesWritten: 1 }
  }

  if (step.type === 'register-json-array') {
    const targetFile = await resolveSafeHomePath(
      home,
      step.path,
      pluginName,
      'register-json-array.path',
    )
    const entryValue = await resolveSafeHomePath(
      home,
      step.value,
      pluginName,
      'register-json-array.value',
    )
    if (!dryRun) {
      const doc = await readJsonObjectOrEmpty(targetFile)
      const list = Array.isArray(doc[step.key])
        ? [...(doc[step.key] as unknown[])]
        : []
      if (!list.some((item) => arrayEntrySource(item) === entryValue)) {
        list.push(entryValue)
      }
      doc[step.key] = list
      await mkdir(dirname(targetFile), { recursive: true })
      await writeFile(targetFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    }
    return { paths: [targetFile], warnings: [], filesWritten: 1 }
  }

  if (step.type === 'upsert-instruction-block') {
    return executeUpsertInstructionBlockStep({
      step,
      targetId,
      home,
      pluginName,
      dryRun,
    })
  }

  throw new Error(
    `不支持的安装步骤类型：${String((step as { type?: unknown }).type)}，当前构建产物可能使用了新版安装协议，请运行 npx @agentweave/install@latest 升级后重试`,
  )
}

export type InstalledTargetOutcome = {
  targetId: string
  targetName: string
  pluginName: string
  method: BuildInstallMethod
  paths: string[]
  warnings: string[]
  filesWritten: number
}

export type InstallFromManifestOptions = {
  buildDir: string
  manifest: BuildManifest
  targets: string[]
  plugins?: string[]
  home?: string
  dryRun?: boolean
}

export type InstallFromManifestResult = {
  plugins: string[]
  dryRun: boolean
  results: InstalledTargetOutcome[]
}

export async function installFromBuildManifest(
  options: InstallFromManifestOptions,
): Promise<InstallFromManifestResult> {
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
        !(SUPPORTED_INSTALL_STEP_TYPES as readonly string[]).includes(stepType)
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
    const paths: string[] = []
    const warnings = [...entry.warnings]
    let filesWritten = 0

    for (const step of plan.steps) {
      const stepOutcome = await executeStep({
        step,
        targetId: entry.targetId,
        home,
        pluginName,
        builtDir,
        dryRun,
      })
      paths.push(...stepOutcome.paths)
      warnings.push(...stepOutcome.warnings)
      filesWritten += stepOutcome.filesWritten
    }

    // Upgrade cleanup: if this target no longer writes a managed rule block,
    // remove any stale <!-- agentweave:<pluginName>:start/end --> block left by an earlier version.
    const hasRuleBlockStep = plan.steps.some(
      (step) => step.type === 'upsert-instruction-block',
    )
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
    })
  }

  return {
    plugins: [...installedPlugins],
    dryRun,
    results,
  }
}
