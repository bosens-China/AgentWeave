import {
  AGENTWEAVE_CONFIG_FILES,
  AGENTWEAVE_SOURCE_DIR,
  BUILD_MANIFEST_FILE,
  createPortablePluginManifest,
  encodeJson,
  extractSkillEntries,
} from '@agentweave/core'
import type {
  BuildManifest,
  ExternalAdapterConfig,
  PluginFormat,
  Resource,
  ResourceKind,
} from '@agentweave/protocol'
import { stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { errorCode, errorMessage } from '../errors.js'
import { readTree } from '../adapters/files.js'
import type { ExternalPluginDriver, Tree } from '../adapters/types.js'
import { utf8Text, validateImport } from './validation.js'
import {
  findSkills,
  jsonAt,
  mcpResources,
  nativeManifestPaths,
  nativeManifests,
  pluginFromFiles,
  pluginFromFilesWithSpec,
  skillFromFiles,
  subtree,
  toText,
} from './plugin.js'

export type ExternalDiscoverAdapter = {
  config: ExternalAdapterConfig
  pluginDriver?: ExternalPluginDriver
}

const CANONICAL_BUILD_ORDER = ['codex', 'claude', 'cursor', 'antigravity']

function isAgentWeaveSourceDir(directory: string): boolean {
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

function ignoredBuildDirectories(files: Tree['files']): Set<string> {
  const ignored = new Set<string>()
  const buildManifestPaths = Object.keys(files).filter(
    (path) =>
      path === BUILD_MANIFEST_FILE || path.endsWith(`/${BUILD_MANIFEST_FILE}`),
  )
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
      }))
    if (!targetDirs.length) continue
    if (hasCanonicalSource && buildDir) {
      // Source repo already contains canonical source; skip the entire CI output dir.
      ignored.add(buildDir)
    } else {
      // Output-only repo: per plugin, keep a single canonical target and ignore other compiled copies.
      const byPlugin = new Map<string, typeof targetDirs>()
      for (const entry of targetDirs) {
        const list = byPlugin.get(entry.pluginName) ?? []
        list.push(entry)
        byPlugin.set(entry.pluginName, list)
      }
      for (const entries of byPlugin.values()) {
        const preferred =
          CANONICAL_BUILD_ORDER.map((id) =>
            entries.find((entry) => entry.targetId === id),
          ).find(Boolean) ?? entries[0]
        for (const entry of entries) {
          if (entry.dir !== preferred.dir) ignored.add(entry.dir)
        }
      }
    }
  }
  return ignored
}

function insideAnyFolder(path: string, folders: Iterable<string>): boolean {
  for (const folder of folders) {
    if (!folder || folder === path || path.startsWith(`${folder}/`)) return true
  }
  return false
}

function collectExternalPrivateDirs(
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

function isStandardRootPlugin(
  files: Tree['files'],
  extraPrivateDirs: ReadonlySet<string>,
): boolean {
  if (!Object.hasOwn(files, 'plugin.json')) return false
  if (
    Object.hasOwn(files, '.codex-plugin/plugin.json') ||
    Object.hasOwn(files, '.claude-plugin/plugin.json') ||
    Object.hasOwn(files, '.cursor-plugin/plugin.json') ||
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

const NATIVE_DOT_MANIFEST_FORMAT: Record<string, PluginFormat> = {
  '.codex-plugin': 'codex',
  '.claude-plugin': 'claude',
  '.cursor-plugin': 'cursor',
}

function sortLayer2Plugins(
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

function claimedByExternalSpec(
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

export function discoverResources(
  files: Tree['files'],
  modes: Record<string, number>,
  name: string,
  only?: ResourceKind,
  warnings?: string[],
  externalAdapters: ExternalDiscoverAdapter[] = [],
): Resource[] {
  const resources: Resource[] = []
  const pluginFolders = new Set<string>()
  const skippedBuildDirs = ignoredBuildDirectories(files)
  const extraPrivateDirs = collectExternalPrivateDirs(externalAdapters)
  function inspect<T>(path: string, parse: () => T): T | undefined {
    try {
      return parse()
    } catch (error) {
      if (!warnings) throw error
      warnings.push(`${path}：${errorMessage(error)}`)
    }
  }
  function collect(resource: Resource, sourcePath: string, path = sourcePath) {
    const validated = inspect(path, () =>
      warnings ? validateImport(resource) : resource,
    )
    if (validated) resources.push({ ...validated, sourcePath })
  }

  let foundTier1SourceDir = false
  if (!only || only === 'plugin') {
    const allPaths = Object.keys(files).sort((a, b) => a.length - b.length)

    // Tier 1a: Fixed AgentWeave source directory (`agentweave/plugin.json`,
    // `agentweave/<name>/plugin.json`, or `<pkg>/agentweave/plugin.json`).
    for (const path of allPaths) {
      if (posix.basename(path) !== 'plugin.json') continue
      const directory = posix.dirname(path)
      if (directory === '.' || !isAgentWeaveSourceDir(directory)) continue
      if (only && directory) continue
      if (insideAnyFolder(directory, skippedBuildDirs)) continue
      if (insideAnyFolder(directory, pluginFolders)) continue
      const plugin = inspect(path, () =>
        pluginFromFiles(
          subtree(files, directory),
          subtree(modes, directory),
          'portable',
          !!warnings,
          extraPrivateDirs,
        ),
      )
      if (!plugin) continue
      foundTier1SourceDir = true
      pluginFolders.add(directory)
      collect(plugin, directory, path)
    }

    // Tier 1b: Repo-root (or scoped root) standard AgentWeave source plugin.
    if (
      !foundTier1SourceDir &&
      !pluginFolders.has('') &&
      isStandardRootPlugin(files, extraPrivateDirs)
    ) {
      const plugin = inspect('plugin.json', () =>
        pluginFromFiles(files, modes, 'portable', !!warnings, extraPrivateDirs),
      )
      if (plugin) {
        pluginFolders.add('')
        collect(plugin, '', 'plugin.json')
      }
    }

    // Layer 2: Unified Native Platform Layer (Built-in 4 + External Mounted Adapters as peers).
    // When Layer 1 found canonical `agentweave/` sources, skip Layer 2.
    if (!foundTier1SourceDir && !pluginFolders.has('')) {
      const layer2Items: {
        resource: Resource
        sourcePath: string
        path: string
      }[] = []
      const portableDirs = new Set<string>()
      const failedNativeDirs = new Set<string>()
      const layer2Dirs = new Set<string>()

      for (const path of allPaths) {
        if (posix.basename(path) !== 'plugin.json') continue
        let directory = posix.dirname(path)
        const dirBase = posix.basename(directory)
        let explicitFormat: PluginFormat | undefined
        if (Object.hasOwn(NATIVE_DOT_MANIFEST_FORMAT, dirBase)) {
          explicitFormat = NATIVE_DOT_MANIFEST_FORMAT[dirBase]
          directory = posix.dirname(directory)
        } else if (directory !== '.' && dirBase.startsWith('.')) {
          // Unknown dot-directory like `.myagent-plugin/plugin.json` is handled by external adapters below.
          continue
        }
        if (directory === '.') directory = ''
        if (only && directory) continue
        if (directory && insideAnyFolder(directory, skippedBuildDirs)) continue
        if (insideAnyFolder(directory, pluginFolders)) continue
        if (insideAnyFolder(directory, portableDirs)) continue
        // Allow sibling native formats in the SAME directory (e.g. .codex-plugin + .claude-plugin),
        // while still preventing nested plugin scanning inside an already discovered parent plugin.
        if (
          [...layer2Dirs].some(
            (existing) =>
              existing !== directory &&
              (existing === '' || directory.startsWith(`${existing}/`)),
          )
        ) {
          continue
        }
        const dirFiles = subtree(files, directory)
        if (
          !explicitFormat &&
          claimedByExternalSpec(dirFiles, externalAdapters)
        ) {
          continue
        }
        const plugin = inspect(path, () => {
          try {
            return pluginFromFiles(
              dirFiles,
              subtree(modes, directory),
              explicitFormat,
              !!warnings,
              extraPrivateDirs,
            )
          } catch (error) {
            if (
              nativeManifestPaths.some(
                (manifest) =>
                  path === manifest || path.endsWith(`/${manifest}`),
              )
            ) {
              failedNativeDirs.add(directory)
            }
            throw error
          }
        })
        if (!plugin) continue
        layer2Dirs.add(directory)
        if (plugin.format === 'portable') portableDirs.add(directory)
        layer2Items.push({ resource: plugin, sourcePath: directory, path })
      }

      if (externalAdapters.length) {
        for (const adapter of externalAdapters) {
          if (adapter.config.pluginSpec) {
            const manifestRel =
              adapter.config.pluginSpec.manifestPath ?? 'plugin.json'
            for (const path of allPaths) {
              if (path !== manifestRel && !path.endsWith(`/${manifestRel}`))
                continue
              const directory =
                path === manifestRel
                  ? ''
                  : path.slice(0, -`/${manifestRel}`.length)
              if (only && directory) continue
              if (directory && insideAnyFolder(directory, skippedBuildDirs))
                continue
              if (insideAnyFolder(directory, pluginFolders)) continue
              if (insideAnyFolder(directory, portableDirs)) continue
              if (
                [...layer2Dirs].some(
                  (existing) =>
                    existing !== directory &&
                    (existing === '' || directory.startsWith(`${existing}/`)),
                )
              ) {
                continue
              }
              const plugin = inspect(path, () =>
                pluginFromFilesWithSpec(
                  subtree(files, directory),
                  subtree(modes, directory),
                  adapter.config.pluginSpec!,
                  !!warnings,
                ),
              )
              if (!plugin) continue
              layer2Dirs.add(directory)
              layer2Items.push({
                resource: plugin,
                sourcePath: directory,
                path,
              })
            }
          }
          if (adapter.pluginDriver?.discoverPlugin) {
            const discovered = inspect(`adapter:${adapter.config.id}`, () =>
              adapter.pluginDriver!.discoverPlugin!({
                files,
                modes,
                helpers: {
                  toText,
                  subtree,
                  encodeJson,
                  extractSkills: extractSkillEntries,
                  createPortableManifest: createPortablePluginManifest,
                },
              }),
            )
            const list = Array.isArray(discovered)
              ? discovered
              : discovered
                ? [discovered]
                : []
            for (const item of list) {
              const sourcePath = item.sourcePath ?? ''
              if (only && sourcePath) continue
              if (sourcePath && insideAnyFolder(sourcePath, skippedBuildDirs))
                continue
              if (insideAnyFolder(sourcePath, pluginFolders)) continue
              if (insideAnyFolder(sourcePath, portableDirs)) continue
              if (
                [...layer2Dirs].some(
                  (existing) =>
                    existing !== sourcePath &&
                    (existing === '' || sourcePath.startsWith(`${existing}/`)),
                )
              ) {
                continue
              }
              layer2Dirs.add(sourcePath)
              layer2Items.push({
                resource: item,
                sourcePath,
                path: sourcePath || `adapter:${adapter.config.id}`,
              })
            }
          }
        }
      }

      for (const dir of failedNativeDirs) pluginFolders.add(dir)
      for (const entry of sortLayer2Plugins(layer2Items)) {
        pluginFolders.add(entry.sourcePath)
        collect(entry.resource, entry.sourcePath, entry.path)
      }
    }
  }

  if (
    (!only || only === 'skill') &&
    !pluginFolders.has('') &&
    !foundTier1SourceDir
  ) {
    const topSkill = inspect('SKILL.md', () =>
      skillFromFiles(files, modes, name),
    )
    if (topSkill) collect(topSkill, '', 'SKILL.md')
    else if (!only)
      for (const { directory, resource } of findSkills(files, modes, '')) {
        if (
          insideAnyFolder(directory, pluginFolders) ||
          insideAnyFolder(directory, skippedBuildDirs)
        )
          continue
        collect(resource, directory, `${directory}/SKILL.md`)
      }
  }
  if (
    !pluginFolders.has('') &&
    !foundTier1SourceDir &&
    (!only || only === 'instructions')
  ) {
    const externalInstructionFiles = externalAdapters.flatMap(({ config }) => {
      if (!config.instructions) return []
      const list = Array.isArray(config.instructions)
        ? config.instructions
        : [config.instructions]
      return list.map((p) => posix.basename(p.replace(/\\/g, '/')))
    })
    const instructionCandidates = [
      ...new Set([
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        ...externalInstructionFiles,
      ]),
    ]
    for (const path of instructionCandidates) {
      if (
        !Object.hasOwn(files, path) ||
        (!only &&
          path !== 'AGENTS.md' &&
          !externalInstructionFiles.includes(path))
      )
        continue
      const text = inspect(path, () =>
        warnings
          ? utf8Text(Buffer.from(files[path], 'base64'))
          : toText(files[path]),
      )
      if (text !== undefined)
        collect(
          { kind: 'instructions', id: 'agents', name: 'AGENTS.md', text },
          path,
        )
    }
  }
  if (
    !pluginFolders.has('') &&
    !foundTier1SourceDir &&
    (!only || only === 'mcp')
  ) {
    const externalMcpByBasename = new Map<
      string,
      {
        key?: string
        variant?: ExternalAdapterConfig['mcp'] extends infer M
          ? M extends { variant?: infer V }
            ? V
            : never
          : never
      }
    >()
    for (const { config } of externalAdapters) {
      if (!config.mcp || config.mcp.format === 'toml') continue
      const base = posix.basename(config.mcp.path.replace(/\\/g, '/'))
      if (!externalMcpByBasename.has(base)) {
        externalMcpByBasename.set(base, {
          key: config.mcp.key,
          variant: config.mcp.variant,
        })
      }
    }
    const mcpPaths = [
      ...new Set(['mcp.json', '.mcp.json', ...externalMcpByBasename.keys()]),
    ]
    for (const path of mcpPaths) {
      inspect(path, () => {
        const document = jsonAt(files, path)
        if (!document) return
        const ext = externalMcpByBasename.get(path)
        for (const resource of mcpResources(
          document,
          ext?.variant,
          warnings && ((message) => warnings.push(`${path}：${message}`)),
          ext?.key,
        ))
          resources.push({ ...resource, sourcePath: path })
      })
    }
  }
  return resources
}

export function parsePluginWithAdapters(
  files: Tree['files'],
  modes: Record<string, number> = {},
  expectedFormat?: PluginFormat,
  validate = false,
  externalAdapters: ExternalDiscoverAdapter[] = [],
): Resource | null {
  const extraPrivateDirs = collectExternalPrivateDirs(externalAdapters)
  const builtin = pluginFromFiles(
    files,
    modes,
    expectedFormat,
    validate,
    extraPrivateDirs,
  )
  if (builtin) return builtin
  for (const adapter of externalAdapters) {
    if (adapter.config.pluginSpec) {
      const parsed = pluginFromFilesWithSpec(
        files,
        modes,
        adapter.config.pluginSpec,
        validate,
      )
      if (parsed) return parsed
    }
    if (adapter.pluginDriver?.discoverPlugin) {
      const discovered = adapter.pluginDriver.discoverPlugin({
        files,
        modes,
        helpers: {
          toText,
          subtree,
          encodeJson,
          extractSkills: extractSkillEntries,
          createPortableManifest: createPortablePluginManifest,
        },
      })
      const first = Array.isArray(discovered) ? discovered[0] : discovered
      if (first) return first
    }
  }
  return null
}

async function optionalFile(path: string) {
  try {
    const status = await stat(path)
    return status.isFile()
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
    return false
  }
}

export async function readPlugin(
  directory: string,
  {
    format,
    validate = false,
  }: { format?: PluginFormat; validate?: boolean } = {},
) {
  const paths = [
    'plugin.json',
    ...(format
      ? format === 'portable'
        ? []
        : [...nativeManifests[format]]
      : nativeManifestPaths),
  ]
  if (
    !(
      await Promise.all(
        paths.map((path) => optionalFile(join(directory, path))),
      )
    ).some(Boolean)
  )
    return null
  const { files, modes } = await readTree(directory, {
    maxFiles: Infinity,
  })
  return pluginFromFiles(files, modes, format, validate)
}
