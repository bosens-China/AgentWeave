import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import { AGENTWEAVE_CONFIG_FILES, BUILD_MANIFEST_FILE } from '@agentweave/core'
import { SOURCE_SNAPSHOT_DIR, type ResourceKind } from '@agentweave/protocol'
import { posix } from 'node:path'
import type { LoadedExternalAdapter } from '../../adapters/external/external.js'
import type { GithubSnapshot } from './github.js'

const NATIVE_DOT_MANIFEST_DIRS = new Set([
  '.codex-plugin',
  '.claude-plugin',
  '.cursor-plugin',
  '.antigravity-plugin',
])

const STANDARD_ROOT_MANIFESTS = new Set([
  'plugin.json',
  '.codex-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  '.antigravity-plugin/plugin.json',
  BUILD_MANIFEST_FILE,
  'SKILL.md',
  ...AGENTWEAVE_CONFIG_FILES,
])

function hasAgentWeaveSourceManifest(paths: readonly string[]): boolean {
  return paths.some((path) => {
    if (posix.basename(path) !== 'plugin.json') return false
    const dir = posix.dirname(path)
    if (dir === '.' || dir.split('/').includes(SOURCE_SNAPSHOT_DIR)) {
      return false
    }
    return (
      dir === 'agentweave' ||
      (dir.startsWith('agentweave/') && dir.split('/').length === 2) ||
      dir.endsWith('/agentweave')
    )
  })
}

export function narrowGithubEntries<T extends { path: string }>(
  entries: T[],
  unsupported: string[],
  scope: ReturnType<typeof selectedScope>,
  externalAdapters: LoadedExternalAdapter[] = [],
): { entries: T[]; unsupported: string[] } {
  if (scope.directory || scope.exact || scope.only || !entries.length) {
    return { entries, unsupported }
  }
  const paths = entries.map((entry) => entry.path)
  const externalManifests = externalAdapters
    .map(({ config }) => config.pluginSpec?.manifestPath)
    .filter((p): p is string => Boolean(p))
  const hasRootExternalManifest = externalManifests.some((manifestRel) =>
    paths.includes(manifestRel),
  )
  const hasRootStandard = paths.some((path) =>
    STANDARD_ROOT_MANIFESTS.has(path),
  )
  const hasTier1Source = hasAgentWeaveSourceManifest(paths)
  const hasRootPackageJson = paths.includes('package.json')
  if (
    hasRootStandard ||
    hasRootExternalManifest ||
    (hasRootPackageJson && !hasTier1Source)
  ) {
    return { entries, unsupported }
  }

  const keptDirs = new Set<string>()
  const keptRootFiles = new Set<string>([
    'mcp.json',
    '.mcp.json',
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    ...AGENTWEAVE_CONFIG_FILES,
    ...externalAdapters.flatMap(({ config }) => {
      const files: string[] = []
      if (config.mcp) {
        files.push(posix.basename(config.mcp.path.replace(/\\/g, '/')))
      }
      if (config.instructions) {
        const list = Array.isArray(config.instructions)
          ? config.instructions
          : [config.instructions]
        for (const item of list) {
          files.push(posix.basename(item.replace(/\\/g, '/')))
        }
      }
      return files
    }),
  ])

  const pkgDirs: string[] = []
  for (const path of paths) {
    const base = posix.basename(path)
    if (base === 'SKILL.md') {
      const dir = posix.dirname(path)
      if (dir !== '.') keptDirs.add(dir)
      continue
    }
    if (base === 'plugin.json') {
      const parent = posix.dirname(path)
      if (parent === '.') continue
      const parentBase = posix.basename(parent)
      if (NATIVE_DOT_MANIFEST_DIRS.has(parentBase)) {
        const pluginDir = posix.dirname(parent)
        if (pluginDir !== '.') keptDirs.add(pluginDir)
      } else if (!parentBase.startsWith('.')) {
        keptDirs.add(parent)
      }
      continue
    }
    if (base === BUILD_MANIFEST_FILE) {
      const dir = posix.dirname(path)
      if (dir !== '.') keptDirs.add(dir)
      continue
    }
    if (base === 'package.json') {
      const dir = posix.dirname(path)
      if (dir !== '.') pkgDirs.push(dir)
      continue
    }
    for (const manifestRel of externalManifests) {
      if (path.endsWith(`/${manifestRel}`)) {
        const dir = path.slice(0, -`/${manifestRel}`.length)
        if (dir) keptDirs.add(dir)
      }
    }
  }

  for (const pkgDir of pkgDirs) {
    const prefix = `${pkgDir}/`
    const looksLikePiPkg = paths.some(
      (path) =>
        path.startsWith(prefix) &&
        (path.endsWith('/SKILL.md') ||
          path.startsWith(`${prefix}extensions/`) ||
          path.startsWith(`${prefix}pi-extension/`)),
    )
    if (looksLikePiPkg) keptDirs.add(pkgDir)
  }

  const dirs = [...keptDirs]
  const keepPath = (path: string) =>
    keptRootFiles.has(path) ||
    dirs.some((dir) => path === dir || path.startsWith(`${dir}/`))

  return {
    entries: entries.filter((entry) => keepPath(entry.path)),
    unsupported: unsupported.filter(keepPath),
  }
}

export function selectedScope(
  snapshot: GithubSnapshot,
  externalAdapters: LoadedExternalAdapter[] = [],
): {
  directory: string
  name: string
  only?: ResourceKind
  exact?: string
} {
  if (snapshot.mode !== 'blob')
    return {
      directory: snapshot.path,
      name: posix.basename(snapshot.path || snapshot.repo),
    }
  let directory = posix.dirname(snapshot.path)
  const name = posix.basename(snapshot.path)
  let only: ResourceKind | undefined
  let exact

  const externalInstructionNames = new Set(
    externalAdapters.flatMap(({ config }) => {
      if (!config.instructions) return []
      const list = Array.isArray(config.instructions)
        ? config.instructions
        : [config.instructions]
      return list.map((p) => posix.basename(p.replace(/\\/g, '/')))
    }),
  )
  const externalMcpNames = new Set(
    externalAdapters
      .filter(({ config }) => Boolean(config.mcp))
      .map(({ config }) =>
        posix.basename(config.mcp!.path.replace(/\\/g, '/')),
      ),
  )
  const matchedExternalManifest = externalAdapters
    .map(({ config }) => config.pluginSpec?.manifestPath)
    .filter((p): p is string => Boolean(p))
    .find(
      (manifestRel) =>
        snapshot.path === manifestRel ||
        snapshot.path.endsWith(`/${manifestRel}`),
    )

  if (name === 'SKILL.md') only = 'skill'
  else if (matchedExternalManifest) {
    only = 'plugin'
    directory =
      snapshot.path === matchedExternalManifest
        ? ''
        : snapshot.path.slice(0, -`/${matchedExternalManifest}`.length)
  } else if (name === 'plugin.json') {
    only = 'plugin'
    if (
      [
        '.codex-plugin',
        '.claude-plugin',
        '.cursor-plugin',
        '.antigravity-plugin',
        '.gemini-plugin',
      ].includes(posix.basename(directory))
    )
      directory = posix.dirname(directory)
  } else if (
    name === 'package.json' &&
    (PLATFORM_ADAPTERS.some((adapter) =>
      Boolean(adapter.manage?.discoverRemote),
    ) ||
      externalAdapters.some(({ pluginDriver }) =>
        Boolean(pluginDriver?.discoverPlugin),
      ))
  ) {
    only = 'plugin'
  } else if (
    ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].includes(name) ||
    externalInstructionNames.has(name)
  ) {
    only = 'instructions'
    exact = snapshot.path
  } else if (
    ['mcp.json', '.mcp.json'].includes(name) ||
    externalMcpNames.has(name)
  ) {
    only = 'mcp'
    exact = snapshot.path
  } else
    throw new Error('此 GitHub 文件不是受支持的 Skill、插件、MCP 或全局指令')
  if (directory === '.') directory = ''
  return {
    directory,
    name: posix.basename(directory || snapshot.repo),
    only,
    exact,
  }
}
