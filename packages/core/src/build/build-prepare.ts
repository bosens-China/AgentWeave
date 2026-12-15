import { join, resolve } from 'node:path'
import { ADAPTER_CORE_HELPERS, type UnifiedAdapter } from '../adapter.js'
import { OFFICIAL_ADAPTERS } from '../adapters/registry.js'
import { compilePlugin } from '../compile/compile.js'
import {
  findPackageAgentWeaveDirs,
  isDirectory,
  readDirectoryTree,
  readExistingBuildManifest,
  readPackageJsonVersion,
  safeChildPath,
} from './build-files.js'
import {
  AGENTWEAVE_SOURCE_DIR,
  FIXED_SOURCE_PATHS,
  loadSourceConfig,
  normalizeRelativePath,
} from '../config.js'
import { buildEncodedMcpEntries } from '../compile/install-plan.js'
import { encodeJson, readPluginSource, subtree } from '../source/source.js'
import {
  compileSpecFromExternal,
  resolveCompileSpec,
} from '../compile/targets.js'
import type {
  AgentWeaveConfig,
  BuildTargetPlugin,
  CompileOptions,
  CompileResult,
  CoreTree,
  PluginMeta,
  PluginSource,
  TargetCompileSpec,
} from '../types.js'

export function ownerFromMeta(meta: PluginMeta) {
  if (typeof meta.author === 'string') return { name: meta.author }
  if (meta.author) return meta.author
  return { name: meta.name }
}

function privateDirForAdapter(
  adapter: BuildTargetPlugin | TargetCompileSpec,
): string | undefined {
  if ('privateDir' in adapter && adapter.privateDir) return adapter.privateDir
  if ('pluginSpec' in adapter && adapter.pluginSpec?.privateDir)
    return adapter.pluginSpec.privateDir
  return undefined
}

function collectPrivateDirMap(
  adapters: Iterable<BuildTargetPlugin>,
  extraTargets: Record<string, TargetCompileSpec>,
): Record<string, string> {
  const map: Record<string, string> = {}
  for (const adapter of adapters) {
    const dir = privateDirForAdapter(adapter)
    if (dir) map[dir] = adapter.id
  }
  for (const [id, spec] of Object.entries(extraTargets)) {
    if (spec.privateDir) map[spec.privateDir] = id
  }
  return map
}

function compileUnpackAdapter(
  source: PluginSource,
  adapter: UnifiedAdapter,
): CompileResult {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const warnings: string[] = []

  for (const skill of source.skills) {
    const prefix = `skills/${skill.id}/`
    for (const [rel, data] of Object.entries(skill.files)) {
      if (rel === 'agents/openai.yaml' && adapter.id !== 'codex') continue
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      if (rel === 'agents/openai.yaml' && adapter.id !== 'codex') continue
      modes[`${prefix}${rel}`] = mode
    }
  }

  if (source.mcps.length && adapter.mcp) {
    const encoded = buildEncodedMcpEntries(
      source,
      adapter.mcp.variant ?? 'standard',
      adapter.id,
      warnings,
    )
    if (Object.keys(encoded).length) {
      files['mcp.json'] = encodeJson({
        [adapter.mcp.key ?? 'mcpServers']: encoded,
      })
    }
  }

  const overlay = source.platforms[adapter.id]
  if (overlay) {
    for (const [rel, data] of Object.entries(overlay.files)) {
      files[rel] = data
    }
    for (const [rel, mode] of Object.entries(overlay.modes ?? {})) {
      modes[rel] = mode
    }
  }

  if (!Object.keys(files).length) {
    throw new Error(`${adapter.name} 没有可构建的 Skills 或 MCP 组件`)
  }
  return {
    tree: Object.keys(modes).length ? { files, modes } : { files },
    warnings,
  }
}

export async function compileForAdapter(
  targetId: string,
  source: PluginSource,
  customAdapters: Map<string, BuildTargetPlugin>,
  extraSpecs: Record<string, TargetCompileSpec>,
  compileOptions?: CompileOptions,
): Promise<CompileResult> {
  const plugin = customAdapters.get(targetId)
  if (plugin) {
    const derivedSpec =
      'pluginSpec' in plugin && plugin.pluginSpec
        ? compileSpecFromExternal({
            id: plugin.id,
            name: plugin.name,
            privateDir: plugin.privateDir,
            pluginSpec: plugin.pluginSpec,
          })
        : 'manifestPath' in plugin
          ? plugin
          : undefined
    const applyTransform = async (
      spec: TargetCompileSpec,
    ): Promise<CompileResult> => {
      if ('transformOverlay' in plugin && plugin.transformOverlay) {
        const rawOverlay = source.platforms[spec.id]
        const transformed = rawOverlay
          ? await plugin.transformOverlay(rawOverlay, source, spec)
          : undefined
        const nextSource = transformed
          ? {
              ...source,
              platforms: { ...source.platforms, [spec.id]: transformed },
            }
          : source
        return compilePlugin(nextSource, spec, compileOptions)
      }
      return compilePlugin(source, spec, compileOptions)
    }
    if ('compile' in plugin && typeof plugin.compile === 'function') {
      const fallbackSpec: TargetCompileSpec = {
        id: plugin.id,
        name: plugin.name,
        manifestPath: 'plugin.json',
        mcpPath: 'mcp.json',
        mcpVariant: 'standard',
        supportsAgents: true,
        rulesFormat: 'none',
        hooksFormat: 'none',
        ...('privateDir' in plugin && plugin.privateDir
          ? { privateDir: plugin.privateDir }
          : {}),
      }
      return plugin.compile(source, {
        spec: derivedSpec,
        compileDefault: (specOverride) =>
          compilePlugin(
            source,
            specOverride ?? derivedSpec ?? extraSpecs[targetId] ?? fallbackSpec,
            compileOptions,
          ),
        helpers: ADAPTER_CORE_HELPERS,
      })
    }
    if (derivedSpec) {
      return applyTransform(derivedSpec)
    }
    return compileUnpackAdapter(source, plugin as UnifiedAdapter)
  }
  const spec = resolveCompileSpec(targetId, extraSpecs)
  return compilePlugin(source, spec, compileOptions)
}

function parseAgentWeaveSubtree(
  awTree: CoreTree,
  rawConfigInput: AgentWeaveConfig | undefined,
  privateDirMap: Record<string, string>,
): { sourceDirLabel: string; sources: PluginSource[] } | null {
  const awFiles = awTree.files
  const awModes = awTree.modes
  if (!Object.keys(awFiles).length) return null

  // 1a. Single-plugin repo: agentweave/plugin.json (or inline config.plugin)
  if (
    Object.hasOwn(awFiles, FIXED_SOURCE_PATHS.manifest) ||
    (rawConfigInput?.plugin &&
      !Object.keys(awFiles).some((p) =>
        p.endsWith(`/${FIXED_SOURCE_PATHS.manifest}`),
      ))
  ) {
    return {
      sourceDirLabel: AGENTWEAVE_SOURCE_DIR,
      sources: [
        readPluginSource(
          { files: awFiles, modes: awModes },
          { config: rawConfigInput, privateDirMap },
        ),
      ],
    }
  }

  // 1b. Monorepo multi-plugin layout: agentweave/<pluginName>/plugin.json
  const subPluginDirs = new Set<string>()
  for (const path of Object.keys(awFiles).sort()) {
    const parts = path.split('/')
    if (parts.length === 2 && parts[1] === FIXED_SOURCE_PATHS.manifest) {
      subPluginDirs.add(parts[0])
    }
  }
  if (subPluginDirs.size > 0) {
    const sources = [...subPluginDirs].sort().map((dirName) =>
      readPluginSource(
        {
          files: subtree(awFiles, dirName),
          modes: subtree(awModes, dirName),
        },
        {
          config: rawConfigInput,
          fallbackId: dirName,
          privateDirMap,
          mergeConfigPluginAsDefaults: true,
        },
      ),
    )
    return { sourceDirLabel: AGENTWEAVE_SOURCE_DIR, sources }
  }

  return null
}

export type BuildPluginProjectOptions = {
  from: string
  config?: AgentWeaveConfig
  outDir?: string
  targets?: string[]
  marketplace?: boolean
  pluginVersion?: string
  extraTargets?: Record<string, TargetCompileSpec>
  extraAdapters?: BuildTargetPlugin[]
  compileOptions?: CompileOptions
}

export async function loadPluginProjectSources(options: {
  from: string
  config?: AgentWeaveConfig
  outDir?: string
  pluginVersion?: string
  extraTargets?: Record<string, TargetCompileSpec>
  extraAdapters?: BuildTargetPlugin[]
}) {
  const repoRoot = resolve(options.from)
  const loaded = options.config
    ? { config: undefined }
    : await loadSourceConfig(repoRoot)
  const rawConfigInput: AgentWeaveConfig | undefined = options.config
    ? options.config
    : loaded.config

  const normalizedOutDir =
    options.outDir !== undefined
      ? normalizeRelativePath(options.outDir, 'outDir')
      : (loaded.config?.outDir ?? options.config?.outDir ?? '.')
  const resolvedOutDir = resolve(repoRoot, normalizedOutDir)
  const ignore = new Set<string>()
  if (resolvedOutDir !== repoRoot) {
    ignore.add(resolvedOutDir)
  } else {
    const previous = await readExistingBuildManifest(repoRoot)
    if (previous) {
      for (const entry of previous.targets) {
        if (typeof entry?.dir === 'string') {
          const safe = safeChildPath(repoRoot, entry.dir)
          if (safe) ignore.add(safe)
        }
      }
    }
  }
  const extraSpecs = options.extraTargets ?? {}
  const allConfiguredAdapters: BuildTargetPlugin[] = [
    ...OFFICIAL_ADAPTERS,
    ...(options.extraAdapters ?? []),
    ...(rawConfigInput?.adapters ?? []),
  ]
  const privateDirMap = collectPrivateDirMap(allConfiguredAdapters, extraSpecs)

  let located: { sourceDirLabel: string; sources: PluginSource[] } | null = null

  // 1. Scoped read: check repoRoot/agentweave/ first so unrelated repo files are never scanned into memory.
  const awDir = join(repoRoot, AGENTWEAVE_SOURCE_DIR)
  if (!ignore.has(resolve(awDir)) && (await isDirectory(awDir))) {
    const awTree = await readDirectoryTree(awDir, ignore)
    located = parseAgentWeaveSubtree(awTree, rawConfigInput, privateDirMap)
  }

  // 2. Monorepo package-scoped layout: <pkg>/agentweave/plugin.json (directory-only discovery, then scoped read)
  if (!located) {
    const pkgDirs = await findPackageAgentWeaveDirs(repoRoot, ignore)
    if (pkgDirs.length > 0) {
      const sources = await Promise.all(
        pkgDirs.map(async (dir) => {
          const pkgTree = await readDirectoryTree(dir, ignore)
          return readPluginSource(pkgTree, {
            config: rawConfigInput,
            privateDirMap,
            mergeConfigPluginAsDefaults: true,
          })
        }),
      )
      located = { sourceDirLabel: '.', sources }
    }
  }

  // 3. Direct plugin directory passed as `from` (e.g. `agentweave-core build ./agentweave`)
  if (!located) {
    const repoTree = await readDirectoryTree(repoRoot, ignore, {
      skipBuildOutputDirs: true,
    })
    located = {
      sourceDirLabel: '.',
      sources: [
        readPluginSource(repoTree, { config: rawConfigInput, privateDirMap }),
      ],
    }
  }

  const overrideVersion = options.pluginVersion?.trim()
  if (options.pluginVersion !== undefined && !overrideVersion) {
    throw new Error('pluginVersion 不能为空')
  }
  const fallbackPkgVersion = overrideVersion
    ? undefined
    : await readPackageJsonVersion(repoRoot)
  for (const source of located.sources) {
    if (overrideVersion) {
      source.meta.version = overrideVersion
    } else if (!source.meta.version && fallbackPkgVersion) {
      source.meta.version = fallbackPkgVersion
    }
  }

  const { sourceDirLabel, sources } = located
  return {
    repoRoot,
    sourceDirLabel,
    sources,
    primary: sources[0],
    config: sources[0].config,
  }
}
