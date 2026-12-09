import {
  BUILD_MANIFEST_VERSION,
  type BuildManifest,
  type BuildTargetSummary,
} from '@agentweave/protocol'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { ADAPTER_CORE_HELPERS, type UnifiedAdapter } from './adapter.js'
import { compilePlugin } from './compile.js'
import {
  AGENTWEAVE_SOURCE_DIR,
  BUILD_MANIFEST_FILE,
  FIXED_SOURCE_PATHS,
  loadSourceConfig,
} from './config.js'
import {
  buildEncodedMcpEntries,
  resolveTargetInstallPlan,
} from './install-plan.js'
import { encodeJson, readPluginSource, subtree } from './source.js'
import { compileSpecFromExternal, resolveCompileSpec } from './targets.js'
import type {
  AgentWeaveConfig,
  BuildTargetPlugin,
  CompileOptions,
  CompileResult,
  CoreTree,
  PluginMeta,
  PluginSource,
  ResolvedCopyRule,
  TargetCompileSpec,
} from './types.js'

const IGNORED_DIRS = new Set(['.git', 'node_modules'])

async function readDirectoryTree(
  root: string,
  ignoreAbsPaths: Set<string>,
): Promise<CoreTree> {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const absRoot = resolve(root)

  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = join(current, entry.name)
      if (ignoreAbsPaths.has(resolve(fullPath))) continue
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        await walk(fullPath)
      } else if (entry.isFile()) {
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

async function writeDirectoryTree(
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

async function applyCopyRules(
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

function ownerFromMeta(meta: PluginMeta) {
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
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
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

async function compileForAdapter(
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

function locatePluginSources(
  repoTree: CoreTree,
  rawConfigInput: AgentWeaveConfig | undefined,
  privateDirMap: Record<string, string>,
): { sourceDirLabel: string; sources: PluginSource[] } {
  const awPrefix = `${AGENTWEAVE_SOURCE_DIR}/`
  const awFiles = subtree(repoTree.files, AGENTWEAVE_SOURCE_DIR)
  const awModes = subtree(repoTree.modes, AGENTWEAVE_SOURCE_DIR)
  const hasAgentWeaveDir = Object.keys(awFiles).length > 0

  if (hasAgentWeaveDir) {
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
  }

  // 2. Monorepo package-scoped layout: <pkg>/agentweave/plugin.json
  const pkgSourceDirs = new Set<string>()
  for (const path of Object.keys(repoTree.files).sort()) {
    if (
      path.endsWith(`/${awPrefix}${FIXED_SOURCE_PATHS.manifest}`) &&
      !path.startsWith(awPrefix)
    ) {
      pkgSourceDirs.add(
        path.slice(0, -`/${FIXED_SOURCE_PATHS.manifest}`.length),
      )
    }
  }
  if (pkgSourceDirs.size > 0) {
    const sources = [...pkgSourceDirs].sort().map((dir) =>
      readPluginSource(
        {
          files: subtree(repoTree.files, dir),
          modes: subtree(repoTree.modes, dir),
        },
        {
          config: rawConfigInput,
          privateDirMap,
          mergeConfigPluginAsDefaults: true,
        },
      ),
    )
    return { sourceDirLabel: '.', sources }
  }

  // 3. Direct plugin directory passed as `from` (e.g. `agentweave build ./agentweave`)
  return {
    sourceDirLabel: '.',
    sources: [
      readPluginSource(repoTree, { config: rawConfigInput, privateDirMap }),
    ],
  }
}

export type BuildPluginProjectOptions = {
  from: string
  config?: AgentWeaveConfig
  outDir?: string
  targets?: string[]
  marketplace?: boolean
  extraTargets?: Record<string, TargetCompileSpec>
  extraAdapters?: BuildTargetPlugin[]
  compileOptions?: CompileOptions
}

export async function loadPluginProjectSources(options: {
  from: string
  config?: AgentWeaveConfig
  outDir?: string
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

  const preliminaryOutDir =
    options.outDir ?? loaded.config?.outDir ?? options.config?.outDir ?? 'dist'
  const resolvedOutDir = resolve(repoRoot, preliminaryOutDir)
  const ignore = new Set<string>([resolvedOutDir])
  const repoTree = await readDirectoryTree(repoRoot, ignore)
  const extraSpecs = options.extraTargets ?? {}
  const allConfiguredAdapters: BuildTargetPlugin[] = [
    ...(options.extraAdapters ?? []),
    ...(rawConfigInput?.adapters ?? []),
  ]
  const privateDirMap = collectPrivateDirMap(allConfiguredAdapters, extraSpecs)
  const { sourceDirLabel, sources } = locatePluginSources(
    repoTree,
    rawConfigInput,
    privateDirMap,
  )
  return {
    repoRoot,
    sourceDirLabel,
    sources,
    primary: sources[0],
    config: sources[0].config,
  }
}

export async function buildPluginProject(
  options: BuildPluginProjectOptions,
): Promise<BuildManifest> {
  const { repoRoot, sourceDirLabel, sources, primary, config } =
    await loadPluginProjectSources(options)
  const extraSpecs = options.extraTargets ?? {}
  const customAdapters = new Map<string, BuildTargetPlugin>()
  for (const adapter of options.extraAdapters ?? []) {
    customAdapters.set(adapter.id, adapter)
  }
  for (const adapter of config.adapters) {
    customAdapters.set(adapter.id, adapter)
  }

  const targetIds = options.targets?.length
    ? [...new Set(options.targets)]
    : config.targets
  const marketplaceEnabled =
    options.marketplace !== undefined
      ? options.marketplace
      : config.marketplace.enabled
  const marketplaceOpts = config.marketplace
  const finalOutDir = resolve(repoRoot, options.outDir ?? config.outDir)
  const relOutDir = relative(repoRoot, finalOutDir).split(sep).join('/') || '.'

  await mkdir(finalOutDir, { recursive: true })

  const summaries: BuildTargetSummary[] = []
  for (const source of sources) {
    for (const targetId of targetIds) {
      const compiled = await compileForAdapter(
        targetId,
        source,
        customAdapters,
        extraSpecs,
        options.compileOptions,
      )
      if (config.copy.length) {
        await applyCopyRules(repoRoot, targetId, config.copy, compiled.tree)
      }
      const targetPluginDir = join(finalOutDir, targetId, source.meta.name)
      await writeDirectoryTree(targetPluginDir, compiled.tree)
      const warnings = [...compiled.warnings]
      const install = await resolveTargetInstallPlan(
        targetId,
        source,
        customAdapters.get(targetId),
        warnings,
      )
      summaries.push({
        targetId,
        pluginName: source.meta.name,
        dir: `${targetId}/${source.meta.name}`,
        files: Object.keys(compiled.tree.files).length,
        warnings,
        install,
      })
    }
  }

  if (marketplaceEnabled) {
    const marketName =
      marketplaceOpts.name ?? `${primary.meta.name}-marketplace`
    const marketDisplayName =
      marketplaceOpts.displayName ??
      primary.meta.displayName ??
      primary.meta.name
    const marketDescription =
      marketplaceOpts.description ??
      primary.meta.description ??
      primary.meta.name
    const marketOwner = marketplaceOpts.owner ?? ownerFromMeta(primary.meta)

    if (targetIds.includes('codex')) {
      const codexMarketPath = join(
        finalOutDir,
        '.agents/plugins/marketplace.json',
      )
      await mkdir(dirname(codexMarketPath), { recursive: true })
      const market = {
        name: marketName,
        interface: { displayName: marketDisplayName },
        plugins: sources.map((source) => {
          const category = marketplaceOpts.category ?? source.meta.category
          return {
            name: source.meta.name,
            source: {
              source: 'local',
              path: `./codex/${source.meta.name}`,
            },
            policy: {
              installation: 'AVAILABLE',
              authentication: 'ON_INSTALL',
            },
            ...(category && { category }),
          }
        }),
      }
      await writeFile(
        codexMarketPath,
        `${JSON.stringify(market, null, 2)}\n`,
        'utf8',
      )
    }
    if (targetIds.includes('claude')) {
      const claudeMarketPath = join(
        finalOutDir,
        '.claude-plugin/marketplace.json',
      )
      await mkdir(dirname(claudeMarketPath), { recursive: true })
      const market = {
        name: marketName,
        owner: marketOwner,
        description: marketDescription,
        ...(primary.meta.version && { version: primary.meta.version }),
        plugins: sources.map((source) => ({
          name: source.meta.name,
          source: `./claude/${source.meta.name}`,
          description: source.meta.description ?? source.meta.name,
          ...(source.meta.version && { version: source.meta.version }),
        })),
      }
      await writeFile(
        claudeMarketPath,
        `${JSON.stringify(market, null, 2)}\n`,
        'utf8',
      )
    }
    if (targetIds.includes('cursor')) {
      const cursorMarketPath = join(
        finalOutDir,
        '.cursor-plugin/marketplace.json',
      )
      await mkdir(dirname(cursorMarketPath), { recursive: true })
      const market = {
        name: marketName,
        owner: { name: marketOwner.name },
        metadata: {
          description: marketDescription,
          ...(primary.meta.version && { version: primary.meta.version }),
        },
        plugins: sources.map((source) => ({
          name: source.meta.name,
          source: `cursor/${source.meta.name}`,
          description: source.meta.description ?? source.meta.name,
          ...(source.meta.version && { version: source.meta.version }),
        })),
      }
      await writeFile(
        cursorMarketPath,
        `${JSON.stringify(market, null, 2)}\n`,
        'utf8',
      )
    }

    // Custom adapter marketplace generators
    for (const targetId of targetIds) {
      const adapter = customAdapters.get(targetId)
      if (
        adapter &&
        'buildMarketplace' in adapter &&
        typeof adapter.buildMarketplace === 'function'
      ) {
        const extraFiles = await adapter.buildMarketplace({
          marketName,
          displayName: marketDisplayName,
          description: marketDescription,
          owner: marketOwner,
          category: marketplaceOpts.category ?? primary.meta.category,
          sources,
          outDir: finalOutDir,
        })
        for (const [relPath, content] of Object.entries(extraFiles)) {
          const dest = join(finalOutDir, relPath)
          await mkdir(dirname(dest), { recursive: true })
          await writeFile(dest, content, 'utf8')
        }
      }
    }
  }

  const manifest: BuildManifest = {
    version: BUILD_MANIFEST_VERSION,
    pluginName: primary.meta.name,
    ...(sources.length > 1 && { plugins: sources.map((s) => s.meta.name) }),
    ...(primary.meta.version && { pluginVersion: primary.meta.version }),
    sourceDir: sourceDirLabel,
    outDir: relOutDir,
    ...(marketplaceEnabled && { marketplace: true }),
    targets: summaries,
  }
  await writeFile(
    join(finalOutDir, BUILD_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )
  return manifest
}
