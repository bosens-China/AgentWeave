import {
  AGENTWEAVE_CONFIG_FILES,
  AGENTWEAVE_SOURCE_DIR,
  BUILD_MANIFEST_FILE,
} from '@agentweave/core'
import { SOURCE_SNAPSHOT_DIR, type BuildManifest } from '@agentweave/protocol'
import { posix } from 'node:path'
import type { Tree } from '../../adapters/types.js'
import { jsonAt } from './plugin.js'

const CANONICAL_BUILD_ORDER = ['cursor', 'antigravity', 'claude', 'codex']

type ParsedBuildTarget = {
  targetId: string
  pluginName: string
  dir: string
  files: number
}

export function insideAnyFolder(
  path: string,
  folders: Iterable<string>,
): boolean {
  for (const folder of folders) {
    if (!folder || folder === path || path.startsWith(`${folder}/`)) return true
  }
  return false
}

export function isAgentWeaveSourceDir(directory: string): boolean {
  if (directory.split('/').includes(SOURCE_SNAPSHOT_DIR)) {
    return false
  }
  if (directory === AGENTWEAVE_SOURCE_DIR) return true
  if (directory.startsWith(`${AGENTWEAVE_SOURCE_DIR}/`)) {
    // agentweave/<pluginName>
    return directory.split('/').length === 2
  }
  // <pkg>/agentweave
  return directory.endsWith(`/${AGENTWEAVE_SOURCE_DIR}`)
}

function normalizeManifestTargetDir(
  buildDir: string,
  rawDir: string,
): string | null {
  const cleaned = posix
    .normalize(rawDir.replace(/\\/g, '/').trim())
    .replace(/^\.\/+/u, '')
    .replace(/\/+$/u, '')
  if (
    !cleaned ||
    cleaned === '.' ||
    cleaned === '..' ||
    cleaned.startsWith('../')
  )
    return null
  const combined = buildDir ? posix.join(buildDir, cleaned) : cleaned
  if (
    !combined ||
    combined === '.' ||
    combined === '..' ||
    combined.startsWith('../')
  ) {
    return null
  }
  return combined
}

function hasAgentWeaveSource(
  files: Tree['files'],
  excludedDirs: ReadonlySet<string>,
): boolean {
  return Object.keys(files).some((path) => {
    if (posix.basename(path) !== 'plugin.json') return false
    const dir = posix.dirname(path)
    return (
      dir !== '.' &&
      !insideAnyFolder(dir, excludedDirs) &&
      isAgentWeaveSourceDir(dir)
    )
  })
}

function parseBuildManifestTargets(files: Tree['files']): {
  manifests: Array<{ buildDir: string; targetDirs: ParsedBuildTarget[] }>
  allTargetDirs: Set<string>
} {
  const buildManifestPaths = Object.keys(files).filter(
    (path) =>
      path === BUILD_MANIFEST_FILE || path.endsWith(`/${BUILD_MANIFEST_FILE}`),
  )
  const manifests: Array<{
    buildDir: string
    targetDirs: ParsedBuildTarget[]
  }> = []
  const allTargetDirs = new Set<string>()
  for (const manifestPath of buildManifestPaths) {
    const buildDir =
      manifestPath === BUILD_MANIFEST_FILE ? '' : posix.dirname(manifestPath)
    const parsed = jsonAt(files, manifestPath) as Partial<BuildManifest> | null
    if (!parsed || !Array.isArray(parsed.targets) || !parsed.targets.length)
      continue
    const targetDirs: ParsedBuildTarget[] = []
    for (const item of parsed.targets) {
      if (
        !item ||
        typeof item.dir !== 'string' ||
        typeof item.targetId !== 'string'
      ) {
        continue
      }
      const dir = normalizeManifestTargetDir(buildDir, item.dir)
      if (!dir) continue
      targetDirs.push({
        targetId: item.targetId,
        pluginName: item.pluginName ?? parsed.pluginName ?? '',
        dir,
        files: item.files,
      })
    }
    if (!targetDirs.length) continue
    manifests.push({ buildDir, targetDirs })
    for (const entry of targetDirs) allTargetDirs.add(entry.dir)
  }
  return { manifests, allTargetDirs }
}

export function declaredBuildTargetDirs(files: Tree['files']): Set<string> {
  return parseBuildManifestTargets(files).allTargetDirs
}

export function ignoredBuildDirectories(files: Tree['files']): Set<string> {
  const ignored = new Set<string>()
  for (const path of Object.keys(files)) {
    const parts = path.split('/')
    const idx = parts.indexOf(SOURCE_SNAPSHOT_DIR)
    if (idx !== -1 && idx < parts.length - 1) {
      ignored.add(parts.slice(0, idx + 1).join('/'))
    }
  }
  const { manifests, allTargetDirs } = parseBuildManifestTargets(files)
  if (!manifests.length) return ignored

  const hasCanonicalSource =
    hasAgentWeaveSource(files, allTargetDirs) ||
    Object.hasOwn(files, 'plugin.json') ||
    AGENTWEAVE_CONFIG_FILES.some((file) => Object.hasOwn(files, file))

  for (const { buildDir, targetDirs } of manifests) {
    if (hasCanonicalSource) {
      if (buildDir) {
        // Source repo already contains canonical source; skip the entire CI output dir.
        ignored.add(buildDir)
      } else {
        // Root build output alongside canonical agentweave/ source: ignore every built target dir.
        for (const entry of targetDirs) ignored.add(entry.dir)
      }
    } else {
      // Output-only repo: per plugin, keep a single non-empty canonical target and ignore other compiled copies.
      const byPlugin = new Map<string, ParsedBuildTarget[]>()
      for (const entry of targetDirs) {
        const list = byPlugin.get(entry.pluginName) ?? []
        list.push(entry)
        byPlugin.set(entry.pluginName, list)
      }
      for (const entries of byPlugin.values()) {
        const nonEmpty = entries.filter((entry) => entry.files > 0)
        const candidates = nonEmpty.length ? nonEmpty : entries
        const preferred =
          CANONICAL_BUILD_ORDER.map((id) =>
            candidates.find((entry) => entry.targetId === id),
          ).find(Boolean) ?? candidates[0]
        for (const entry of entries) {
          if (entry.dir !== preferred.dir) ignored.add(entry.dir)
        }
      }
    }
  }
  return ignored
}
