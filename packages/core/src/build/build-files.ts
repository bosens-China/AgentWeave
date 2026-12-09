import { createHash } from 'node:crypto'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { BuildManifest } from '@agentweave/protocol'
import {
  AGENTWEAVE_SOURCE_DIR,
  BUILD_MANIFEST_FILE,
  FIXED_SOURCE_PATHS,
  normalizeRelativePath,
} from '../config.js'
import type {
  CoreTree,
  ResolvedCopyRule,
  ResolvedExcludeRule,
} from '../types.js'

const IGNORED_DIRS = new Set(['.git', 'node_modules'])
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db'])
const TEMP_DIR_PREFIXES = ['.agentweave-stage-', '.agentweave-backup-']

function isTempDirName(name: string): boolean {
  return TEMP_DIR_PREFIXES.some((prefix) => name.startsWith(prefix))
}

export function computeTreeIntegrity(files: Record<string, string>): string {
  const hash = createHash('sha256')
  for (const rel of Object.keys(files).sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(Buffer.from(files[rel], 'base64'))
    hash.update('\0')
  }
  return `sha256-${hash.digest('hex')}`
}

export async function readExistingBuildManifest(
  outDir: string,
): Promise<BuildManifest | null> {
  try {
    const raw = await readFile(join(outDir, BUILD_MANIFEST_FILE), 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/u, '')) as unknown
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray((parsed as Partial<BuildManifest>).targets)
    ) {
      return parsed as BuildManifest
    }
  } catch {
    // Missing or unreadable previous manifest is ignored.
  }
  return null
}

export function safeChildPath(baseDir: string, relPath: string): string | null {
  try {
    const normalized = normalizeRelativePath(relPath, 'path')
    const absBase = resolve(baseDir)
    const candidate = resolve(absBase, normalized)
    if (candidate !== absBase && candidate.startsWith(`${absBase}${sep}`)) {
      return candidate
    }
  } catch {
    // Reject unsafe paths from stale/corrupt manifests.
  }
  return null
}

export async function pruneEmptyParentDirs(
  dirPath: string,
  stopAtDir: string,
): Promise<void> {
  const absStop = resolve(stopAtDir)
  let current = resolve(dirPath)
  while (current !== absStop && current.startsWith(`${absStop}${sep}`)) {
    try {
      const entries = await readdir(current)
      if (entries.length > 0) break
      await rmdir(current)
      current = dirname(current)
    } catch {
      break
    }
  }
}

export function previousMarketplaceFilesOf(manifest: BuildManifest): string[] {
  if (Array.isArray(manifest.marketplaceFiles)) {
    return manifest.marketplaceFiles.filter(
      (item): item is string =>
        typeof item === 'string' && item.trim().length > 0,
    )
  }
  if (!manifest.marketplace) return []
  const ids = new Set(manifest.targets.map((t) => t.targetId))
  const inferred: string[] = []
  if (ids.has('codex')) inferred.push('.agents/plugins/marketplace.json')
  if (ids.has('claude')) inferred.push('.claude-plugin/marketplace.json')
  if (ids.has('cursor')) inferred.push('.cursor-plugin/marketplace.json')
  return inferred
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

function globToRegExp(pattern: string): RegExp {
  const cleaned = pattern.replace(/^\.\//u, '').replace(/^\/+/u, '')
  let body = ''
  let i = 0
  while (i < cleaned.length) {
    if (cleaned[i] === '*' && cleaned[i + 1] === '*') {
      if (cleaned[i + 2] === '/') {
        body += '(?:.*/)?'
        i += 3
      } else {
        body += '.*'
        i += 2
      }
    } else if (cleaned[i] === '*') {
      body += '[^/]*'
      i += 1
    } else if (cleaned[i] === '?') {
      body += '[^/]'
      i += 1
    } else {
      body += escapeRegex(cleaned[i])
      i += 1
    }
  }
  const hasSlash = cleaned.includes('/')
  return new RegExp(hasSlash ? `^${body}$` : `(?:^|/)${body}$`)
}

export function applyExcludeRules(
  targetId: string,
  rules: ResolvedExcludeRule[],
  tree: CoreTree,
  protectedPaths: Set<string>,
): void {
  const active = rules
    .filter((rule) => !rule.targets || rule.targets.includes(targetId))
    .map((rule) => globToRegExp(rule.pattern))
  if (!active.length) return
  for (const rel of Object.keys(tree.files)) {
    if (protectedPaths.has(rel)) continue
    if (active.some((re) => re.test(rel))) {
      delete tree.files[rel]
      if (tree.modes) delete tree.modes[rel]
    }
  }
  if (tree.modes && !Object.keys(tree.modes).length) {
    delete tree.modes
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

export async function readPackageJsonVersion(
  repoRoot: string,
): Promise<string | undefined> {
  try {
    const raw = await readFile(join(repoRoot, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).version === 'string'
    ) {
      const version = (
        (parsed as Record<string, unknown>).version as string
      ).trim()
      return version || undefined
    }
  } catch {
    // Missing or unreadable package.json is fine.
  }
  return undefined
}

export async function findPackageAgentWeaveDirs(
  repoRoot: string,
  ignoreAbsPaths: Set<string>,
): Promise<string[]> {
  const found: string[] = []
  const absRoot = resolve(repoRoot)

  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true })
    if (
      current !== absRoot &&
      entries.some((e) => e.isFile() && e.name === BUILD_MANIFEST_FILE)
    ) {
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      if (IGNORED_DIRS.has(entry.name) || isTempDirName(entry.name)) continue
      const fullPath = join(current, entry.name)
      if (ignoreAbsPaths.has(resolve(fullPath))) continue
      if (entry.name === AGENTWEAVE_SOURCE_DIR && current !== absRoot) {
        if (await isFile(join(fullPath, FIXED_SOURCE_PATHS.manifest))) {
          found.push(fullPath)
          continue
        }
      }
      await walk(fullPath)
    }
  }

  await walk(absRoot)
  return found
}

export async function readDirectoryTree(
  root: string,
  ignoreAbsPaths: Set<string>,
  options?: { skipBuildOutputDirs?: boolean },
): Promise<CoreTree> {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const absRoot = resolve(root)

  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true })
    if (
      options?.skipBuildOutputDirs &&
      current !== absRoot &&
      entries.some((e) => e.isFile() && e.name === BUILD_MANIFEST_FILE)
    ) {
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = join(current, entry.name)
      if (ignoreAbsPaths.has(resolve(fullPath))) continue
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || isTempDirName(entry.name)) continue
        await walk(fullPath)
      } else if (entry.isFile()) {
        if (IGNORED_FILES.has(entry.name)) continue
        const rel = relative(absRoot, fullPath).split(sep).join('/')
        const content = await readFile(fullPath)
        files[rel] = content.toString('base64')
        const info = await stat(fullPath)
        if ((info.mode & 0o111) !== 0) {
          modes[rel] = info.mode & 0o777
        }
      }
    }
  }

  await walk(absRoot)
  return Object.keys(modes).length ? { files, modes } : { files }
}

export async function writeDirectoryTree(
  destDir: string,
  tree: CoreTree,
): Promise<void> {
  await rm(destDir, { recursive: true, force: true })
  await mkdir(destDir, { recursive: true })
  for (const [rel, base64] of Object.entries(tree.files)) {
    const targetPath = join(destDir, rel)
    await mkdir(dirname(targetPath), { recursive: true })
    await writeFile(targetPath, Buffer.from(base64, 'base64'))
    const mode = tree.modes?.[rel]
    if (mode !== undefined) {
      await chmod(targetPath, mode)
    }
  }
}

export async function applyCopyRules(
  repoRoot: string,
  targetId: string,
  rules: ResolvedCopyRule[],
  tree: CoreTree,
): Promise<void> {
  for (const rule of rules) {
    if (rule.targets && !rule.targets.includes(targetId)) continue
    const absFrom = resolve(repoRoot, rule.from)
    const info = await stat(absFrom).catch(() => null)
    if (!info) {
      throw new Error(`copy 来源路径不存在：${rule.from}`)
    }
    if (info.isFile()) {
      const content = await readFile(absFrom)
      tree.files[rule.to] = content.toString('base64')
      if ((info.mode & 0o111) !== 0) {
        tree.modes = tree.modes ?? {}
        tree.modes[rule.to] = info.mode & 0o777
      }
    } else if (info.isDirectory()) {
      const sub = await readDirectoryTree(absFrom, new Set())
      for (const [rel, data] of Object.entries(sub.files)) {
        tree.files[`${rule.to}/${rel}`] = data
      }
      for (const [rel, mode] of Object.entries(sub.modes ?? {})) {
        tree.modes = tree.modes ?? {}
        tree.modes[`${rule.to}/${rel}`] = mode
      }
    }
  }
}
