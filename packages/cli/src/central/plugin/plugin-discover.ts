import {
  createPortablePluginManifest,
  encodeJson,
  extractSkillEntries,
} from '@agentweave/core'
import type {
  ExternalAdapterConfig,
  PluginFormat,
  Resource,
  ResourceKind,
} from '@agentweave/protocol'
import { posix } from 'node:path'
import { errorMessage } from '../../errors.js'
import type { Tree } from '../../adapters/types.js'
import { utf8Text, validateImport } from '../validation.js'
import {
  findSkills,
  jsonAt,
  mcpResources,
  nativeManifestPaths,
  pluginFromFiles,
  pluginFromFilesWithSpec,
  skillFromFiles,
  subtree,
  toText,
} from './plugin.js'
import {
  NATIVE_DOT_MANIFEST_FORMAT,
  claimedByExternalSpec,
  collectExternalPrivateDirs,
  ignoredBuildDirectories,
  insideAnyFolder,
  isAgentWeaveSourceDir,
  isStandardRootPlugin,
  sortLayer2Plugins,
  type ExternalDiscoverAdapter,
} from './plugin-discover-helpers.js'

export type { ExternalDiscoverAdapter } from './plugin-discover-helpers.js'
export { parsePluginWithAdapters, readPlugin } from './plugin-read.js'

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
