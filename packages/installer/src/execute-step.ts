import { recordPendingCleanup } from '@agentweave/protocol/node'
import type { BuildInstallStep } from '@agentweave/protocol'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { executeCopyFilesStep } from './copy-files-step.js'
import {
  resolveBuiltinTargetRoot,
  resolveSafeHomePath,
  resolveSafeSubpath,
} from './detect.js'
import { executeUpsertInstructionBlockStep } from './instruction-steps.js'
import { isRecord, readJsonObjectOrEmpty } from './json.js'
import { executeNativeCliStep } from './native-install.js'
import { piRegistration } from './pi-registration.js'
import {
  assertDestinationNotSymlink,
  readLocalTreeSafe,
  writeTreeFilesDetailed,
} from './snapshot.js'

function arrayEntrySource(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (isRecord(entry) && typeof entry.source === 'string') return entry.source
  return undefined
}

function normalizeStepPathForTarget(targetId: string, rawPath: string): string {
  if (targetId === 'pi') {
    const trimmed = rawPath.trim()
    if (trimmed === '~/.pi/agent') return '{{piRoot}}'
    if (trimmed.startsWith('~/.pi/agent/')) {
      return `{{piRoot}}/${trimmed.slice('~/.pi/agent/'.length)}`
    }
    if (trimmed.startsWith('~/.pi/agent\\')) {
      return `{{piRoot}}/${trimmed.slice('~/.pi/agent\\'.length)}`
    }
  }
  return rawPath
}

async function resolveMergedPiMcpServers(
  destDir: string,
  nextServers: string[] | undefined,
): Promise<string[] | undefined> {
  if (nextServers === undefined) return undefined
  let prevRaw: string
  try {
    prevRaw = await readFile(join(destDir, '.agentweave-package.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return nextServers
    return undefined
  }
  try {
    const parsed = JSON.parse(prevRaw.replace(/^\uFEFF/u, '')) as unknown
    if (isRecord(parsed) && Array.isArray(parsed.mcpServers)) {
      const prevServers = parsed.mcpServers.filter(
        (item): item is string =>
          typeof item === 'string' && item.trim() !== '',
      )
      return [...new Set([...prevServers, ...nextServers])].sort()
    }
  } catch {
    // Preserve conservative legacy uninstall fallback if existing marker is malformed.
  }
  return undefined
}

export async function executeInstallStep(options: {
  step: BuildInstallStep
  targetId: string
  targetName: string
  home: string
  pluginName: string
  builtDir: string
  dryRun: boolean
  piMcpServers?: string[]
}): Promise<{
  paths: string[]
  warnings: string[]
  filesWritten: number
  cleanupPending?: boolean
}> {
  const {
    step,
    targetId,
    targetName,
    home,
    pluginName,
    builtDir,
    dryRun,
    piMcpServers,
  } = options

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
      normalizeStepPathForTarget(targetId, step.to),
      pluginName,
      'copy-dir.to',
    )
    const snapshot = await readLocalTreeSafe(srcDir)
    const piRoot =
      targetId === 'pi' ? await resolveBuiltinTargetRoot('pi', home) : null
    const piDefaultDir = piRoot
      ? join(piRoot, 'agentweave-packages', pluginName)
      : null
    if (
      targetId === 'pi' &&
      piDefaultDir &&
      relative(destDir, piDefaultDir) === '' &&
      !Object.hasOwn(snapshot.files, '.agentweave-package.json')
    ) {
      const mergedMcpServers = await resolveMergedPiMcpServers(
        destDir,
        piMcpServers,
      )
      snapshot.files['.agentweave-package.json'] = Buffer.from(
        `${JSON.stringify(
          {
            id: pluginName,
            name: pluginName,
            managedBy: 'installer',
            ...(mergedMcpServers !== undefined && {
              mcpServers: mergedMcpServers,
            }),
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
    }
    if (dryRun) {
      await assertDestinationNotSymlink(destDir)
      return {
        paths: [destDir],
        warnings: [],
        filesWritten: Object.keys(snapshot.files).length,
      }
    }
    const outcome = await writeTreeFilesDetailed(destDir, snapshot, { home })
    const warnings = [...outcome.warnings]
    if (outcome.usedInPlace) {
      warnings.push(
        '目录正被占用，已原地增量更新文件；当前会话可能需要重新加载。',
      )
    }
    const pendingEntries = [
      ...outcome.busyEmptyDirs.map((dir) => ({
        targetId,
        targetName,
        pluginName,
        path: dir,
        reason: 'occupied-empty-dir' as const,
      })),
      ...outcome.staleTempDirs.map((dir) => ({
        targetId,
        targetName,
        pluginName,
        path: dir,
        reason: 'stale-temp' as const,
      })),
    ]
    if (pendingEntries.length) {
      await recordPendingCleanup(home, pendingEntries)
    }
    return {
      paths: [destDir],
      warnings,
      filesWritten: outcome.written,
      cleanupPending: pendingEntries.length > 0,
    }
  }

  if (step.type === 'copy-files') {
    return executeCopyFilesStep({
      step: {
        ...step,
        to: normalizeStepPathForTarget(targetId, step.to),
      },
      home,
      pluginName,
      builtDir,
      dryRun,
    })
  }

  if (step.type === 'copy-skills') {
    const srcRoot = resolveSafeSubpath(
      builtDir,
      step.from ?? 'skills',
      'copy-skills.from',
    )
    const destBase = await resolveSafeHomePath(
      home,
      normalizeStepPathForTarget(targetId, step.to),
      pluginName,
      'copy-skills.to',
    )
    const entries = await readdir(srcRoot, { withFileTypes: true })
    const paths: string[] = []
    const warnings: string[] = []
    let filesWritten = 0
    let usedInPlace = false
    let cleanupPending = false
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
      if (dryRun) {
        await assertDestinationNotSymlink(skillDest)
        filesWritten += Object.keys(snapshot.files).length
        continue
      }
      const outcome = await writeTreeFilesDetailed(skillDest, snapshot, {
        home,
      })
      filesWritten += outcome.written
      warnings.push(...outcome.warnings)
      if (outcome.usedInPlace) usedInPlace = true
      const pendingEntries = [
        ...outcome.busyEmptyDirs.map((dir) => ({
          targetId,
          targetName,
          pluginName,
          path: dir,
          reason: 'occupied-empty-dir' as const,
        })),
        ...outcome.staleTempDirs.map((dir) => ({
          targetId,
          targetName,
          pluginName,
          path: dir,
          reason: 'stale-temp' as const,
        })),
      ]
      if (pendingEntries.length) {
        cleanupPending = true
        await recordPendingCleanup(home, pendingEntries)
      }
    }
    if (usedInPlace) {
      warnings.push(
        '技能目录正被占用，已原地增量更新文件；当前会话可能需要重新加载。',
      )
    }
    return { paths, warnings, filesWritten, cleanupPending }
  }

  if (step.type === 'merge-json') {
    const targetFile = await resolveSafeHomePath(
      home,
      normalizeStepPathForTarget(targetId, step.path),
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
      normalizeStepPathForTarget(targetId, step.path),
      pluginName,
      'register-json-array.path',
    )
    const entryValue = await resolveSafeHomePath(
      home,
      normalizeStepPathForTarget(targetId, step.value),
      pluginName,
      'register-json-array.value',
    )
    const piRoot =
      targetId === 'pi' ? await resolveBuiltinTargetRoot('pi', home) : null
    if (
      targetId === 'pi' &&
      piRoot &&
      step.key === 'packages' &&
      targetFile === join(piRoot, 'settings.json') &&
      entryValue === join(piRoot, 'agentweave-packages', pluginName)
    ) {
      const doc = await readJsonObjectOrEmpty(targetFile)
      if (doc.packages !== undefined && !Array.isArray(doc.packages))
        throw new Error('Pi 的 packages 配置不是数组，无法安全更新。')
      const { packages: next, replaced } = await piRegistration(
        doc.packages ?? [],
        home,
        pluginName,
        entryValue,
      )
      const changed = JSON.stringify(next) !== JSON.stringify(doc.packages)
      if (changed && !dryRun) {
        await mkdir(dirname(targetFile), { recursive: true })
        await writeFile(
          targetFile,
          JSON.stringify({ ...doc, packages: next }, null, 2) + '\n',
          'utf8',
        )
      }
      return {
        paths: [targetFile],
        filesWritten: changed ? 1 : 0,
        warnings: replaced
          ? ['Pi 将使用独立安装的插件。已保留原管理端目录，请核对资源库版本。']
          : [],
      }
    }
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
