import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import {
  AGENTWEAVE_CONFIG_FILES,
  AGENTWEAVE_SOURCE_DIR,
  BUILD_MANIFEST_FILE,
} from '@agentweave/core'
import {
  SOURCE_SNAPSHOT_DIR,
  type BuildManifest,
  type ExternalAdapterConfig,
  type PluginFormat,
  type Resource,
} from '@agentweave/protocol'
import { posix } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { ExternalPluginDriver, Tree } from '../../adapters/types.js'
import { jsonAt, mcpResources, toText } from './plugin.js'

export type ExternalDiscoverAdapter = {
  config: ExternalAdapterConfig
  pluginDriver?: ExternalPluginDriver
}

export function mergeDiscoverAdapters(
  externalAdapters: ExternalDiscoverAdapter[],
): ExternalDiscoverAdapter[] {
  const seen = new Set(externalAdapters.map((a) => a.config.id))
  const official: ExternalDiscoverAdapter[] = []
  for (const adapter of PLATFORM_ADAPTERS) {
    if (seen.has(adapter.id)) continue
    if (adapter.manage?.nativePluginKind) continue
    if (!adapter.manage?.discoverRemote && !adapter.build?.pluginSpec) continue
    official.push({
      config: {
        id: adapter.id,
        name: adapter.name,
        root: adapter.paths.root,
        ...(adapter.build?.privateDir && {
          privateDir: adapter.build.privateDir,
        }),
        ...(adapter.build?.pluginSpec && {
          pluginSpec: adapter.build.pluginSpec,
        }),
      },
      ...(adapter.manage?.discoverRemote && {
        pluginDriver: {
          discoverPlugin: adapter.manage.discoverRemote as NonNullable<
            ExternalDiscoverAdapter['pluginDriver']
          >['discoverPlugin'],
        },
      }),
    })
  }
  return [...official, ...externalAdapters]
}

const CANONICAL_BUILD_ORDER = ['cursor', 'antigravity', 'claude', 'codex']

export function isAgentWeaveSourceDir(directory: string): boolean {
  if (directory === AGENTWEAVE_SOURCE_DIR) return true
  if (directory.startsWith(`${AGENTWEAVE_SOURCE_DIR}/`)) {
    // agentweave/<pluginName>
    return directory.split('/').length === 2
  }
  // <pkg>/agentweave
  return directory.endsWith(`/${AGENTWEAVE_SOURCE_DIR}`)
}

function hasAgentWeaveSource(files: Tree['files']): boolean {
  return Object.keys(files).some((path) => {
    if (posix.basename(path) !== 'plugin.json') return false
    const dir = posix.dirname(path)
    return dir !== '.' && isAgentWeaveSourceDir(dir)
  })
}

export function ignoredBuildDirectories(files: Tree['files']): Set<string> {
  const ignored = new Set<string>()
  const buildManifestPaths = Object.keys(files).filter(
    (path) =>
      path === BUILD_MANIFEST_FILE || path.endsWith(`/${BUILD_MANIFEST_FILE}`),
  )
  if (
    Object.keys(files).some((path) =>
      path.startsWith(`${SOURCE_SNAPSHOT_DIR}/`),
    )
  ) {
    ignored.add(SOURCE_SNAPSHOT_DIR)
  }
  if (!buildManifestPaths.length) return ignored

  const hasCanonicalSource =
    hasAgentWeaveSource(files) ||
    Object.hasOwn(files, 'plugin.json') ||
    AGENTWEAVE_CONFIG_FILES.some((file) => Object.hasOwn(files, file))

  for (const manifestPath of buildManifestPaths) {
    const buildDir =
      manifestPath === BUILD_MANIFEST_FILE ? '' : posix.dirname(manifestPath)
    const parsed = jsonAt(files, manifestPath) as Partial<BuildManifest> | null
    if (!parsed || !Array.isArray(parsed.targets) || !parsed.targets.length)
      continue
    const targetDirs = parsed.targets
      .filter(
        (
          item,
        ): item is {
          targetId: string
          pluginName?: string
          dir: string
          files: number
          warnings: string[]
        } =>
          Boolean(
            item &&
            typeof item.dir === 'string' &&
            typeof item.targetId === 'string',
          ),
      )
      .map((item) => ({
        targetId: item.targetId,
        pluginName: item.pluginName ?? parsed.pluginName ?? '',
        dir: buildDir ? posix.join(buildDir, item.dir) : item.dir,
        files: item.files,
      }))
    if (!targetDirs.length) continue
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
      const byPlugin = new Map<string, typeof targetDirs>()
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

export function insideAnyFolder(
  path: string,
  folders: Iterable<string>,
): boolean {
  for (const folder of folders) {
    if (!folder || folder === path || path.startsWith(`${folder}/`)) return true
  }
  return false
}

export function collectExternalPrivateDirs(
  externalAdapters: ExternalDiscoverAdapter[],
): Set<string> {
  const dirs = new Set<string>()
  for (const { config, pluginDriver } of externalAdapters) {
    const dir =
      pluginDriver?.privateDir ??
      config.pluginSpec?.privateDir ??
      config.privateDir ??
      `.${config.id}`
    dirs.add(dir)
  }
  return dirs
}

export function isStandardRootPlugin(
  files: Tree['files'],
  extraPrivateDirs: ReadonlySet<string>,
): boolean {
  if (!Object.hasOwn(files, 'plugin.json')) return false
  if (
    Object.hasOwn(files, '.codex-plugin/plugin.json') ||
    Object.hasOwn(files, '.claude-plugin/plugin.json') ||
    Object.hasOwn(files, '.cursor-plugin/plugin.json') ||
    Object.hasOwn(files, '.antigravity-plugin/plugin.json') ||
    Object.hasOwn(files, 'mcp_config.json')
  ) {
    return false
  }
  if (AGENTWEAVE_CONFIG_FILES.some((file) => Object.hasOwn(files, file))) {
    return true
  }
  const rootManifest = jsonAt(files, 'plugin.json')
  if (
    typeof rootManifest?.$schema === 'string' &&
    /^https:\/\/agent-plugins\.org\/schemas\/[^/]+\/plugin\.schema\.json$/.test(
      rootManifest.$schema,
    )
  ) {
    return true
  }
  return Object.keys(files).some((path) => {
    if (
      path === 'mcp.json' ||
      path.startsWith('agents/') ||
      (path.startsWith('rules/') && path !== 'rules/AGENTS.md') ||
      /^\.(codex|claude|cursor|antigravity)\//.test(path)
    ) {
      return true
    }
    if (extraPrivateDirs.size && path.includes('/')) {
      return extraPrivateDirs.has(path.split('/')[0])
    }
    return false
  })
}

const FORMAT_PRIORITY: Record<string, number> = {
  portable: 0,
  codex: 1,
  claude: 2,
  cursor: 3,
  antigravity: 4,
}

export const NATIVE_DOT_MANIFEST_FORMAT: Record<string, PluginFormat> = {
  '.codex-plugin': 'codex',
  '.claude-plugin': 'claude',
  '.cursor-plugin': 'cursor',
  '.antigravity-plugin': 'antigravity',
}

export function sortLayer2Plugins(
  items: { resource: Resource; sourcePath: string; path: string }[],
) {
  const groups = new Map<
    string,
    { resource: Resource; sourcePath: string; path: string }[]
  >()
  for (const item of items) {
    const key = item.resource.id.toLowerCase()
    const bucket = groups.get(key) ?? []
    if (
      !bucket.some(
        (existing) =>
          existing.sourcePath === item.sourcePath &&
          existing.resource.format === item.resource.format,
      )
    ) {
      bucket.push(item)
    }
    groups.set(key, bucket)
  }
  const ordered: { resource: Resource; sourcePath: string; path: string }[] = []
  for (const bucket of groups.values()) {
    bucket.sort((a, b) => {
      const compDiff =
        (b.resource.components?.length ?? 0) -
        (a.resource.components?.length ?? 0)
      if (compDiff !== 0) return compDiff
      const rankA = FORMAT_PRIORITY[a.resource.format ?? ''] ?? 5
      const rankB = FORMAT_PRIORITY[b.resource.format ?? ''] ?? 5
      return rankA - rankB || a.sourcePath.localeCompare(b.sourcePath)
    })
    ordered.push(...bucket)
  }
  return ordered
}

export function claimedByExternalSpec(
  dirFiles: Tree['files'],
  externalAdapters: ExternalDiscoverAdapter[],
): boolean {
  return externalAdapters.some(({ config }) => {
    const spec = config.pluginSpec
    if (!spec) return false
    const manifestPath = spec.manifestPath ?? 'plugin.json'
    if (!Object.hasOwn(dirFiles, manifestPath)) return false
    if (manifestPath !== 'plugin.json') return true
    if (
      spec.mcpPath &&
      !['mcp.json', '.mcp.json', 'mcp_config.json'].includes(spec.mcpPath) &&
      Object.hasOwn(dirFiles, spec.mcpPath)
    ) {
      return true
    }
    return false
  })
}

export function collectNativePluginOutputDirs(
  allPaths: string[],
  externalAdapters: ExternalDiscoverAdapter[],
  target: Set<string>,
): void {
  for (const path of allPaths) {
    if (posix.basename(path) !== 'plugin.json') continue
    let directory = posix.dirname(path)
    const dirBase = posix.basename(directory)
    if (Object.hasOwn(NATIVE_DOT_MANIFEST_FORMAT, dirBase)) {
      directory = posix.dirname(directory)
      if (directory === '.') directory = ''
      if (directory) target.add(directory)
    }
  }
  for (const adapter of externalAdapters) {
    const manifestRel = adapter.config.pluginSpec?.manifestPath
    if (!manifestRel || manifestRel === 'plugin.json') continue
    for (const path of allPaths) {
      if (path === manifestRel || path.endsWith(`/${manifestRel}`)) {
        const directory =
          path === manifestRel ? '' : path.slice(0, -`/${manifestRel}`.length)
        if (directory) target.add(directory)
      }
    }
  }
}

export function discoverStandaloneMcpResources(
  files: Tree['files'],
  externalAdapters: ExternalDiscoverAdapter[],
  inspect: <T>(path: string, parse: () => T) => T | undefined,
  warnings?: string[],
): Resource[] {
  const results: Resource[] = []
  const externalMcpByBasename = new Map<
    string,
    {
      key?: string
      format?: 'jsonc' | 'toml'
      variant?: ExternalAdapterConfig['mcp'] extends infer M
        ? M extends { variant?: infer V }
          ? V
          : never
        : never
    }
  >()
  for (const { config } of externalAdapters) {
    if (!config.mcp) continue
    const base = posix.basename(config.mcp.path.replace(/\\/g, '/'))
    if (!externalMcpByBasename.has(base)) {
      externalMcpByBasename.set(base, {
        key: config.mcp.key,
        format: config.mcp.format,
        variant: config.mcp.variant,
      })
    }
  }
  const mcpPaths = [
    ...new Set(['mcp.json', '.mcp.json', ...externalMcpByBasename.keys()]),
  ]
  for (const path of mcpPaths) {
    if (!Object.hasOwn(files, path)) continue
    inspect(path, () => {
      const ext = externalMcpByBasename.get(path)
      let document: Record<string, unknown> | null | undefined
      if (ext?.format === 'toml') {
        const parsed = parseToml(toText(files[path]))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          document = parsed as Record<string, unknown>
        }
      } else {
        document = jsonAt(files, path)
      }
      if (!document) return
      for (const resource of mcpResources(
        document,
        ext?.variant,
        warnings && ((message) => warnings.push(`${path}：${message}`)),
        ext?.key,
      ))
        results.push({ ...resource, sourcePath: path })
    })
  }
  return results
}
