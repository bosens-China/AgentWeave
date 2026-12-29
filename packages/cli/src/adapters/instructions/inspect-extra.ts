import {
  parsePortableRuleFrontmatter,
  splitFrontmatter,
} from '@agentweave/core'
import type {
  PluginInstructionBlockStatus,
  TargetExtraRuleFileSnapshot,
  TargetPluginRuleFileSnapshot,
} from '@agentweave/protocol'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { utf8Text } from '../../central/validation.js'
import { errorCode } from '../../errors.js'
import type { NativeTarget } from '../types.js'

const MAX_RULE_SCAN_DEPTH = 3
const IGNORED_FS_ERRORS = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'])

export function countLines(text: string): number {
  if (!text) return 0
  return text.split(/\r?\n/u).length
}

function isIgnoredFsError(error: unknown): boolean {
  const code = errorCode(error)
  return typeof code === 'string' && IGNORED_FS_ERRORS.has(code)
}

export async function readOptionalFileBytes(
  filePath: string,
): Promise<Buffer | null> {
  try {
    return await readFile(filePath)
  } catch (error) {
    if (isIgnoredFsError(error)) return null
    throw error
  }
}

async function readOptionalDir(dirPath: string) {
  try {
    return await readdir(dirPath, { withFileTypes: true })
  } catch (error) {
    if (isIgnoredFsError(error)) return null
    throw error
  }
}

async function readOptionalStat(filePath: string) {
  try {
    return await stat(filePath)
  } catch (error) {
    if (isIgnoredFsError(error)) return null
    throw error
  }
}

async function collectRuleFiles(
  rootDir: string,
  extensions: ReadonlySet<string>,
): Promise<string[]> {
  const results: string[] = []
  async function walk(dir: string, depth: number) {
    const entries = await readOptionalDir(dir)
    if (!entries) return
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      const info = entry.isSymbolicLink() ? await readOptionalStat(full) : entry
      if (!info) continue
      if (info.isDirectory()) {
        if (!entry.isSymbolicLink() && depth < MAX_RULE_SCAN_DEPTH) {
          await walk(full, depth + 1)
        }
      } else if (info.isFile()) {
        if (extensions.has(extname(entry.name).toLowerCase())) {
          results.push(full)
        }
      }
    }
  }
  await walk(rootDir, 0)
  return results
}

type ParsedRuleMeta = {
  alwaysApply: boolean
  trigger?: string
  description?: string
  globs?: string
}

function parseCursorRuleMeta(rawContent: string): ParsedRuleMeta {
  const { frontmatter } = splitFrontmatter(rawContent)
  const meta = parsePortableRuleFrontmatter(frontmatter)
  const alwaysApply =
    meta.alwaysApply === true || (meta.alwaysApply !== false && !meta.globs)
  return {
    alwaysApply,
    ...(meta.description && { description: meta.description }),
    ...(meta.globs && { globs: meta.globs }),
  }
}

function parseAntigravityRuleMeta(
  filePath: string,
  rawContent: string,
): ParsedRuleMeta {
  const base = basename(filePath, extname(filePath))
  if (base === 'AGENTS' || base === 'GEMINI') {
    return { alwaysApply: true }
  }
  const { frontmatter } = splitFrontmatter(rawContent)
  const trigger = frontmatter.trigger?.trim()
  const meta = parsePortableRuleFrontmatter(frontmatter)
  const alwaysApply = trigger
    ? trigger === 'always_on'
    : meta.alwaysApply === true || (meta.alwaysApply !== false && !meta.globs)
  return {
    alwaysApply,
    ...(trigger && { trigger }),
    ...(meta.description && { description: meta.description }),
    ...(meta.globs && { globs: meta.globs }),
  }
}

export async function inspectTargetExtraRuleFiles(
  target: NativeTarget,
  handledPaths: ReadonlySet<string>,
): Promise<TargetExtraRuleFileSnapshot[]> {
  const extras: TargetExtraRuleFileSnapshot[] = []
  const primaryPath = target.instructions
  if (!primaryPath) return extras

  // Cursor-style rules directory (~/.cursor/rules/*.mdc)
  if (primaryPath.toLowerCase().endsWith('.mdc')) {
    const rulesDir = dirname(primaryPath)
    const ruleFiles = await collectRuleFiles(rulesDir, new Set(['.mdc', '.md']))
    for (const filePath of ruleFiles) {
      if (handledPaths.has(resolve(filePath))) continue
      const bytes = await readOptionalFileBytes(filePath)
      if (bytes === null) continue
      let rawContent: string
      try {
        rawContent = utf8Text(bytes)
      } catch (error) {
        extras.push({
          targetId: target.id,
          targetName: target.name,
          path: filePath,
          kind: 'cursor-rule',
          alwaysApply: true,
          lineCount: 0,
          byteLength: bytes.byteLength,
          rawContent: '',
          error: error instanceof Error ? error.message : String(error),
        })
        continue
      }
      const meta = parseCursorRuleMeta(rawContent)
      if (!meta.alwaysApply) continue
      extras.push({
        targetId: target.id,
        targetName: target.name,
        path: filePath,
        kind: 'cursor-rule',
        alwaysApply: true,
        ...(meta.description && { description: meta.description }),
        ...(meta.globs && { globs: meta.globs }),
        lineCount: countLines(rawContent),
        byteLength: bytes.byteLength,
        rawContent,
      })
    }
  }

  // Fallback AGENTS.override.md discovery if not already declared in instructionsPaths
  if (basename(primaryPath).toLowerCase() === 'agents.md') {
    const overridePath = join(dirname(primaryPath), 'AGENTS.override.md')
    if (!handledPaths.has(resolve(overridePath))) {
      const bytes = await readOptionalFileBytes(overridePath)
      if (bytes !== null) {
        try {
          const rawContent = utf8Text(bytes)
          extras.push({
            targetId: target.id,
            targetName: target.name,
            path: overridePath,
            kind: 'override',
            alwaysApply: true,
            lineCount: countLines(rawContent),
            byteLength: bytes.byteLength,
            rawContent,
          })
        } catch (error) {
          extras.push({
            targetId: target.id,
            targetName: target.name,
            path: overridePath,
            kind: 'override',
            alwaysApply: true,
            lineCount: 0,
            byteLength: bytes.byteLength,
            rawContent: '',
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
  }

  return extras
}

async function readPluginManifestInfo(
  pluginDir: string,
  manifestRelPath: string,
  fallbackName: string,
): Promise<{ name: string; disabled: boolean }> {
  const bytes = await readOptionalFileBytes(join(pluginDir, manifestRelPath))
  if (!bytes) return { name: fallbackName, disabled: false }
  try {
    const parsed = JSON.parse(
      bytes.toString('utf8').replace(/^\uFEFF/u, ''),
    ) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      const name =
        typeof record.name === 'string' && record.name.trim()
          ? record.name.trim()
          : fallbackName
      return { name, disabled: record.disabled === true }
    }
  } catch {
    // Ignore invalid plugin manifest and fall back to directory name.
  }
  return { name: fallbackName, disabled: false }
}

export async function inspectTargetPluginRuleFiles(
  target: NativeTarget,
  pluginStatus: ReadonlyMap<
    string,
    Exclude<PluginInstructionBlockStatus, 'orphaned'>
  >,
): Promise<TargetPluginRuleFileSnapshot[]> {
  const plugin = target.plugin
  if (!plugin) return []

  const format: 'antigravity' | 'cursor-mdc' | null =
    plugin.kind === 'antigravity'
      ? 'antigravity'
      : plugin.kind === 'cursor'
        ? 'cursor-mdc'
        : plugin.kind === 'custom' &&
            (plugin.spec.rulesFormat === 'antigravity' ||
              plugin.spec.rulesFormat === 'cursor-mdc')
          ? plugin.spec.rulesFormat
          : null
  if (!format) return []

  const manifestRelPath =
    plugin.kind === 'custom'
      ? (plugin.spec.manifestPath ?? 'plugin.json')
      : plugin.kind === 'antigravity'
        ? 'plugin.json'
        : '.cursor-plugin/plugin.json'
  const extensions =
    format === 'antigravity'
      ? new Set(['.md', '.mdc'])
      : new Set(['.mdc', '.md'])

  const pluginEntries = await readOptionalDir(plugin.root)
  if (!pluginEntries) return []

  const results: TargetPluginRuleFileSnapshot[] = []
  for (const entry of pluginEntries.sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const pluginDir = join(plugin.root, entry.name)
    const info = entry.isSymbolicLink()
      ? await readOptionalStat(pluginDir)
      : entry
    if (!info?.isDirectory()) continue

    const rulesDir = join(pluginDir, 'rules')
    const ruleFiles = await collectRuleFiles(rulesDir, extensions)
    if (!ruleFiles.length) continue

    const manifest = await readPluginManifestInfo(
      pluginDir,
      manifestRelPath,
      entry.name,
    )
    const status: Exclude<PluginInstructionBlockStatus, 'orphaned'> =
      entry.isSymbolicLink()
        ? 'unverified'
        : manifest.disabled
          ? 'disabled'
          : (pluginStatus.get(manifest.name.toLowerCase()) ??
            pluginStatus.get(entry.name.toLowerCase()) ??
            'installed')

    for (const filePath of ruleFiles) {
      const relativePath = relative(pluginDir, filePath).replaceAll('\\', '/')
      const bytes = await readOptionalFileBytes(filePath)
      if (bytes === null) continue
      let rawContent: string
      try {
        rawContent = utf8Text(bytes)
      } catch (error) {
        results.push({
          targetId: target.id,
          targetName: target.name,
          pluginName: manifest.name,
          status,
          path: filePath,
          relativePath,
          alwaysApply: false,
          lineCount: 0,
          byteLength: bytes.byteLength,
          rawContent: '',
          error: error instanceof Error ? error.message : String(error),
        })
        continue
      }
      const meta =
        format === 'antigravity'
          ? parseAntigravityRuleMeta(filePath, rawContent)
          : parseCursorRuleMeta(rawContent)
      results.push({
        targetId: target.id,
        targetName: target.name,
        pluginName: manifest.name,
        status,
        path: filePath,
        relativePath,
        alwaysApply: meta.alwaysApply,
        ...(meta.trigger && { trigger: meta.trigger }),
        ...(meta.description && { description: meta.description }),
        ...(meta.globs && { globs: meta.globs }),
        lineCount: countLines(rawContent),
        byteLength: bytes.byteLength,
        rawContent,
      })
    }
  }

  return results
}
