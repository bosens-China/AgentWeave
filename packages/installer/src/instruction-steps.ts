import {
  pluginInstructionBlockId,
  upsertManagedBlock,
  type BuildInstallStep,
} from '@agentweave/protocol'
import {
  removeInstructionBlockFromFiles,
  resolveEnvRoot,
} from '@agentweave/protocol/node'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveInstallerAdapter } from './adapters.js'
import { resolveSafeHomePath, resolveSafeSubpath } from './detect.js'

type UpsertInstructionBlockStep = Extract<
  BuildInstallStep,
  { type: 'upsert-instruction-block' }
>

async function resolveSafeWithinRoot(
  rootDir: string,
  relPath: string,
  label: string,
): Promise<string> {
  const absRoot = resolve(rootDir)
  const resolved = resolveSafeSubpath(absRoot, relPath, label)
  const rel = relative(absRoot, resolved)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} 超出允许目录范围：${relPath}`)
  }
  let current = absRoot
  let canonicalRoot: string | undefined
  for (const part of rel.split(sep)) {
    current = join(current, part)
    let info
    try {
      info = await lstat(current)
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        break
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      canonicalRoot ??= await realpath(absRoot)
      const target = await realpath(current).catch((cause: unknown) => {
        throw new Error(`${label} 无法解析符号链接：${current}`, { cause })
      })
      const linkRel = relative(canonicalRoot, target)
      if (
        linkRel === '..' ||
        linkRel.startsWith(`..${sep}`) ||
        isAbsolute(linkRel) ||
        (!linkRel && current === resolved)
      ) {
        throw new Error(`${label} 符号链接超出目标目录边界：${current}`)
      }
    }
  }
  return resolved
}

export async function resolveTargetInstructionPath(
  home: string,
  targetId: string,
  rawPath: string,
  pluginName: string,
  label: string,
): Promise<string> {
  if (targetId === 'codex' && rawPath.startsWith('~/.codex/')) {
    const codexRoot = resolveEnvRoot(home, 'CODEX_HOME', '.codex')
    return resolveSafeWithinRoot(
      codexRoot,
      rawPath.slice('~/.codex/'.length),
      label,
    )
  }
  if (targetId === 'claude' && rawPath.startsWith('~/.claude/')) {
    const claudeRoot = resolveEnvRoot(home, 'CLAUDE_CONFIG_DIR', '.claude')
    return resolveSafeWithinRoot(
      claudeRoot,
      rawPath.slice('~/.claude/'.length),
      label,
    )
  }
  if (targetId === 'pi' && rawPath.startsWith('~/.pi/agent/')) {
    const piRoot = resolveEnvRoot(home, 'PI_CODING_AGENT_DIR', '.pi/agent')
    return resolveSafeWithinRoot(
      piRoot,
      rawPath.slice('~/.pi/agent/'.length),
      label,
    )
  }
  return resolveSafeHomePath(home, rawPath, pluginName, label)
}

export async function executeUpsertInstructionBlockStep(options: {
  step: UpsertInstructionBlockStep
  targetId: string
  home: string
  pluginName: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[]; filesWritten: number }> {
  const { step, targetId, home, pluginName, dryRun } = options
  const expectedBlockId = pluginInstructionBlockId(pluginName)
  if (step.blockId !== expectedBlockId) {
    throw new Error(
      `构建产物中的规则区块标识「${step.blockId}」与插件名称「${pluginName}」不匹配（预期 ${expectedBlockId}），已拒绝写入`,
    )
  }

  const defaultFile = await resolveTargetInstructionPath(
    home,
    targetId,
    step.path,
    pluginName,
    'upsert-instruction-block.path',
  )
  const overrideFiles: string[] = []
  for (const rawOverride of step.overridePaths ?? []) {
    overrideFiles.push(
      await resolveTargetInstructionPath(
        home,
        targetId,
        rawOverride,
        pluginName,
        'upsert-instruction-block.overridePaths',
      ),
    )
  }

  let targetFile = defaultFile
  let existingRaw: string | null = null
  for (const overrideFile of overrideFiles) {
    try {
      const text = await readFile(overrideFile, 'utf8')
      if (text.trim()) {
        targetFile = overrideFile
        existingRaw = text
        break
      }
    } catch {
      // Override file absent; fall through to default path.
    }
  }

  if (existingRaw === null) {
    try {
      existingRaw = await readFile(targetFile, 'utf8')
    } catch {
      existingRaw = null
    }
  }

  const upserted = upsertManagedBlock(
    existingRaw,
    step.content,
    expectedBlockId,
  )
  if (!dryRun) {
    await mkdir(dirname(targetFile), { recursive: true })
    await writeFile(targetFile, upserted.text, 'utf8')
  }

  // Clean any stale copy of the same plugin block from sibling candidate paths
  // (e.g. when a user later creates AGENTS.override.md after installing into AGENTS.md).
  const paths = [targetFile]
  const warnings: string[] = []
  const siblingPaths = [...new Set([defaultFile, ...overrideFiles])].filter(
    (candidate) => candidate !== targetFile,
  )
  if (siblingPaths.length) {
    const cleaned = await removeInstructionBlockFromFiles(
      siblingPaths,
      pluginName,
      dryRun,
    )
    if (cleaned.found) {
      for (const p of cleaned.paths) {
        if (!paths.includes(p)) paths.push(p)
      }
    }
    warnings.push(...cleaned.warnings)
  }

  return { paths, warnings, filesWritten: 1 }
}

export async function cleanupStaleInstructionBlocks(options: {
  targetId: string
  home: string
  pluginName: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[] }> {
  const { targetId, home, pluginName, dryRun } = options
  const adapter = resolveInstallerAdapter(targetId)
  const rulesFormat = adapter?.pluginSpec?.rulesFormat ?? 'none'
  if (!adapter?.instructions || rulesFormat !== 'none') {
    return { paths: [], warnings: [] }
  }
  const rawList = Array.isArray(adapter.instructions)
    ? adapter.instructions
    : [adapter.instructions]
  const resolvedPaths: string[] = []
  for (const rawPath of rawList) {
    resolvedPaths.push(
      await resolveTargetInstructionPath(
        home,
        targetId,
        rawPath,
        pluginName,
        'cleanup-instruction-block.path',
      ),
    )
  }
  const cleaned = await removeInstructionBlockFromFiles(
    resolvedPaths,
    pluginName,
    dryRun,
  )
  const warnings = [...cleaned.warnings]
  if (cleaned.found) {
    warnings.unshift(`已清理旧版残留规则区块（${cleaned.paths.join(', ')}）`)
  }
  return { paths: cleaned.paths, warnings }
}
