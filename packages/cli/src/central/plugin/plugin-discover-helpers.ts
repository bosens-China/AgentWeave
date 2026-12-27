import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import { AGENTWEAVE_CONFIG_FILES } from '@agentweave/core'
import type {
  ExternalAdapterConfig,
  PluginFormat,
  Resource,
} from '@agentweave/protocol'
import { posix } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { ExternalPluginDriver, Tree } from '../../adapters/types.js'
import { jsonAt, mcpResources, toText } from './plugin.js'
export {
  declaredBuildTargetDirs,
  ignoredBuildDirectories,
  insideAnyFolder,
  isAgentWeaveSourceDir,
} from './plugin-build-dirs.js'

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
