import {
  COMPOSITION_LOCK_FILE,
  type CompositionUpdateResult,
} from '@agentweave/protocol'
import { basename, join, resolve } from 'node:path'
import { OFFICIAL_ADAPTERS } from '../adapters/registry.js'
import { composePluginSources } from '../compose/merge.js'
import {
  buildUpdateResult,
  resolveUpstreamImports,
  runPrepareHook,
} from '../compose/resolve.js'
import { readLocalSkillsOnlyRepo } from '../compose/skills-discovery-io.js'
import { assertSourceCompatibility } from '../compose/spec.js'
import {
  AGENTWEAVE_SOURCE_DIR,
  FIXED_SOURCE_PATHS,
  loadSourceConfig,
  normalizeRelativePath,
  resolveSourceConfig,
} from '../config.js'
import { readPluginSource, subtree } from '../source/source.js'
import type {
  AgentWeaveConfig,
  BuildTargetPlugin,
  CompileOptions,
  CoreTree,
  PluginMeta,
  PluginSource,
  SourceConfigInput,
  TargetCompileSpec,
} from '../types.js'
import {
  findPackageAgentWeaveDirs,
  isDirectory,
  isFile,
  readDirectoryTree,
  readExistingBuildManifest,
  readPackageJsonVersion,
  safeChildPath,
} from './build-files.js'

export { compileForAdapter } from './compile-adapter.js'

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

function parseAgentWeaveSubtree(
  awTree: CoreTree,
  rawConfigInput: SourceConfigInput,
  privateDirMap: Record<string, string>,
): { sourceDirLabel: string; sources: PluginSource[] } | null {
  const awFiles = awTree.files
  const awModes = awTree.modes
  if (!Object.keys(awFiles).length && !rawConfigInput?.plugin) return null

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
  /** Refresh upstream imports lockfile entries (`true` for all, or array of specific sources). */
  update?: boolean | string[]
  /** Local filesystem directory overrides for upstream imports. */
  overrides?: Record<string, string>
  /** Custom cache root directory (defaults to `~/.agentweave/cache` or `AGENTWEAVE_CACHE_DIR`). */
  cacheDir?: string
  /** Custom `fetch` implementation for Release archive downloads. */
  fetchImpl?: typeof fetch
  /** Override `@agentweave/core` version for compatibility checks in tests. */
  coreVersion?: string
  /** Skip executing local `prepare` hook commands. */
  skipPrepare?: boolean
  /** Disable resolving upstream imports (used when loading single-layer upstream repos). */
  composeImports?: boolean
}

export async function loadPluginProjectSources(
  options: Omit<
    BuildPluginProjectOptions,
    'targets' | 'marketplace' | 'compileOptions'
  >,
) {
  const repoRoot = resolve(options.from)
  const loaded = options.config
    ? { config: undefined }
    : await loadSourceConfig(repoRoot)
  const rawConfigInput: SourceConfigInput = options.config
    ? options.config
    : loaded.config
  const resolvedTopConfig = resolveSourceConfig(rawConfigInput)

  if (resolvedTopConfig.prepare && !options.skipPrepare) {
    await runPrepareHook(resolvedTopConfig.prepare, repoRoot, repoRoot)
  }

  const normalizedOutDir =
    options.outDir !== undefined
      ? normalizeRelativePath(options.outDir, 'outDir')
      : resolvedTopConfig.outDir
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

  const awDir = join(repoRoot, AGENTWEAVE_SOURCE_DIR)
  if (!ignore.has(resolve(awDir)) && (await isDirectory(awDir))) {
    const awTree = await readDirectoryTree(awDir, ignore)
    located = parseAgentWeaveSubtree(awTree, rawConfigInput, privateDirMap)
  }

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

  // Pure composition host configured via `agentweave.config.*` without an `agentweave/` directory.
  if (
    !located &&
    resolvedTopConfig.plugin &&
    !(await isFile(join(repoRoot, FIXED_SOURCE_PATHS.manifest)))
  ) {
    located = {
      sourceDirLabel: AGENTWEAVE_SOURCE_DIR,
      sources: [
        readPluginSource(
          { files: {} },
          { config: rawConfigInput, privateDirMap },
        ),
      ],
    }
  }

  if (
    !located &&
    options.composeImports === false &&
    !(await isFile(join(repoRoot, FIXED_SOURCE_PATHS.manifest)))
  ) {
    const skillsOnly = await readLocalSkillsOnlyRepo(repoRoot, {
      fallbackId: basename(repoRoot),
      config: rawConfigInput,
    })
    if (skillsOnly) {
      located = { sourceDirLabel: '.', sources: [skillsOnly] }
    }
  }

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
    assertSourceCompatibility(source.meta, {
      originLabel: source.meta.name,
      coreVersion: options.coreVersion,
    })
  }

  let finalSources = located.sources
  if (
    options.composeImports !== false &&
    resolvedTopConfig.imports.length > 0
  ) {
    if (finalSources.length > 1) {
      throw new Error(
        '多插件仓库不支持在根配置中共享顶层 imports，请在独立的聚合插件目录中配置 imports',
      )
    }
    const resolvedUpstreams = await resolveUpstreamImports({
      repoRoot,
      imports: resolvedTopConfig.imports,
      privateDirMap,
      overrides: options.overrides,
      update: options.update,
      cacheDir: options.cacheDir,
      fetchImpl: options.fetchImpl,
      coreVersion: options.coreVersion,
      loadLocalProject: (localDir) =>
        loadPluginProjectSources({
          from: localDir,
          extraTargets: options.extraTargets,
          extraAdapters: options.extraAdapters,
          coreVersion: options.coreVersion,
          skipPrepare: options.skipPrepare,
          composeImports: false,
        }),
    })
    finalSources = [
      composePluginSources({
        upstreams: resolvedUpstreams.upstreams,
        host: finalSources[0],
      }),
    ]
  }

  return {
    repoRoot,
    sourceDirLabel: located.sourceDirLabel,
    sources: finalSources,
    primary: finalSources[0],
    config: finalSources[0].config,
  }
}

export async function updatePluginProjectImports(options: {
  from: string
  config?: AgentWeaveConfig
  sources?: string[]
  overrides?: Record<string, string>
  cacheDir?: string
  fetchImpl?: typeof fetch
  coreVersion?: string
  skipPrepare?: boolean
  extraTargets?: Record<string, TargetCompileSpec>
  extraAdapters?: BuildTargetPlugin[]
}): Promise<CompositionUpdateResult> {
  const repoRoot = resolve(options.from)
  const loaded = options.config
    ? { config: undefined }
    : await loadSourceConfig(repoRoot)
  const rawConfigInput: SourceConfigInput = options.config ?? loaded.config
  const config = resolveSourceConfig(rawConfigInput)

  if (!config.imports.length) {
    return buildUpdateResult({
      lockPath: join(repoRoot, COMPOSITION_LOCK_FILE),
      updatedLock: false,
      items: [],
    })
  }

  const privateDirMap = collectPrivateDirMap(
    [
      ...OFFICIAL_ADAPTERS,
      ...(options.extraAdapters ?? []),
      ...config.adapters,
    ],
    options.extraTargets ?? {},
  )

  const resolved = await resolveUpstreamImports({
    repoRoot,
    imports: config.imports,
    privateDirMap,
    overrides: options.overrides,
    update: options.sources?.length ? options.sources : true,
    cacheDir: options.cacheDir,
    fetchImpl: options.fetchImpl,
    coreVersion: options.coreVersion,
    loadLocalProject: (localDir) =>
      loadPluginProjectSources({
        from: localDir,
        extraTargets: options.extraTargets,
        extraAdapters: options.extraAdapters,
        coreVersion: options.coreVersion,
        skipPrepare: options.skipPrepare,
        composeImports: false,
      }),
  })
  return buildUpdateResult({
    lockPath: resolved.lockPath,
    updatedLock: resolved.updatedLock,
    items: resolved.items,
  })
}
