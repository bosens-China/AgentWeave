import {
  BUILD_MANIFEST_VERSION,
  INSTALL_API_VERSION,
  type BuildManifest,
  type BuildTargetSummary,
} from '@agentweave/protocol'
import { relative, resolve, sep } from 'node:path'
import { assertAdapterApiVersion, type UnifiedAdapter } from '../adapter.js'
import {
  applyCopyRules,
  applyExcludeRules,
  computeTreeIntegrity,
} from './build-files.js'
import { commitBuild } from './build-commit.js'
import {
  compileForAdapter,
  loadPluginProjectSources,
  ownerFromMeta,
  type BuildPluginProjectOptions,
} from './build-prepare.js'
import { AGENTWEAVE_SOURCE_DIR, normalizeRelativePath } from '../config.js'
import { resolveTargetInstallPlan } from '../compile/install-plan.js'
import { resolveCompileSpec } from '../compile/targets.js'
import type { BuildTargetPlugin, CoreTree } from '../types.js'

export { computeTreeIntegrity } from './build-files.js'
export {
  loadPluginProjectSources,
  type BuildPluginProjectOptions,
} from './build-prepare.js'

export async function buildPluginProject(
  options: BuildPluginProjectOptions,
): Promise<BuildManifest> {
  const { repoRoot, sourceDirLabel, sources, primary, config } =
    await loadPluginProjectSources(options)
  const extraSpecs = options.extraTargets ?? {}
  const customAdapters = new Map<string, BuildTargetPlugin>()
  for (const adapter of options.extraAdapters ?? []) {
    assertAdapterApiVersion(adapter as UnifiedAdapter)
    customAdapters.set(adapter.id, adapter)
  }
  for (const adapter of config.adapters) {
    assertAdapterApiVersion(adapter as UnifiedAdapter)
    customAdapters.set(adapter.id, adapter)
  }

  const targetIds = options.targets?.length
    ? [...new Set(options.targets)]
    : config.targets
  const normalizedOutDir =
    options.outDir !== undefined
      ? normalizeRelativePath(options.outDir, 'outDir')
      : config.outDir
  const finalOutDir = resolve(repoRoot, normalizedOutDir)
  const outAtRoot = finalOutDir === repoRoot
  const relOutDir = relative(repoRoot, finalOutDir).split(sep).join('/') || '.'
  const marketplaceOpts = config.marketplace
  const marketplaceEnabled =
    options.marketplace !== undefined
      ? options.marketplace
      : config.explicitMarketplace
        ? config.marketplace.enabled
        : outAtRoot

  if (outAtRoot && targetIds.includes(AGENTWEAVE_SOURCE_DIR)) {
    throw new Error(
      `输出目录为仓库根目录（.）时，目标平台 ID 不能为保留目录名「${AGENTWEAVE_SOURCE_DIR}」`,
    )
  }

  // Phase 1: Compile, filter, compute integrity, and prepare ALL artifacts in memory.
  // Any failure here aborts cleanly before touching any existing files on disk.
  const preparedTargets: Array<{
    dir: string
    tree: CoreTree
    summary: BuildTargetSummary
  }> = []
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
      if (config.exclude.length) {
        const plugin = customAdapters.get(targetId)
        const manifestPath =
          plugin && 'pluginSpec' in plugin && plugin.pluginSpec?.manifestPath
            ? plugin.pluginSpec.manifestPath
            : plugin && 'manifestPath' in plugin && plugin.manifestPath
              ? plugin.manifestPath
              : !plugin
                ? resolveCompileSpec(targetId, extraSpecs).manifestPath
                : 'plugin.json'
        applyExcludeRules(
          targetId,
          config.exclude,
          compiled.tree,
          new Set([manifestPath]),
        )
      }
      const warnings = [...compiled.warnings]
      const install = await resolveTargetInstallPlan(
        targetId,
        source,
        customAdapters.get(targetId),
        warnings,
      )
      const relTargetDir = `${targetId}/${source.meta.name}`
      preparedTargets.push({
        dir: relTargetDir,
        tree: compiled.tree,
        summary: {
          targetId,
          pluginName: source.meta.name,
          dir: relTargetDir,
          files: Object.keys(compiled.tree.files).length,
          integrity: computeTreeIntegrity(compiled.tree.files),
          warnings,
          install,
        },
      })
    }
  }

  const marketAtRoot = outAtRoot || marketplaceOpts.location === 'root'
  const marketBaseDir = marketAtRoot ? repoRoot : finalOutDir
  const marketSourcePrefix = outAtRoot || !marketAtRoot ? '' : `${relOutDir}/`
  const preparedMarketFiles: Record<string, string> = {}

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
      const market = {
        name: marketName,
        interface: { displayName: marketDisplayName },
        plugins: sources.map((source) => {
          const category = marketplaceOpts.category ?? source.meta.category
          return {
            name: source.meta.name,
            source: {
              source: 'local',
              path: `./${marketSourcePrefix}codex/${source.meta.name}`,
            },
            policy: {
              installation: 'AVAILABLE',
              authentication: 'ON_INSTALL',
            },
            ...(category && { category }),
          }
        }),
      }
      preparedMarketFiles['.agents/plugins/marketplace.json'] =
        `${JSON.stringify(market, null, 2)}\n`
    }
    if (targetIds.includes('claude')) {
      const market = {
        name: marketName,
        owner: marketOwner,
        description: marketDescription,
        ...(primary.meta.version && { version: primary.meta.version }),
        plugins: sources.map((source) => ({
          name: source.meta.name,
          source: `./${marketSourcePrefix}claude/${source.meta.name}`,
          description: source.meta.description ?? source.meta.name,
          ...(source.meta.version && { version: source.meta.version }),
        })),
      }
      preparedMarketFiles['.claude-plugin/marketplace.json'] =
        `${JSON.stringify(market, null, 2)}\n`
    }
    if (targetIds.includes('cursor')) {
      const market = {
        name: marketName,
        owner: { name: marketOwner.name },
        metadata: {
          description: marketDescription,
          ...(primary.meta.version && { version: primary.meta.version }),
        },
        plugins: sources.map((source) => ({
          name: source.meta.name,
          source: `${marketSourcePrefix}cursor/${source.meta.name}`,
          description: source.meta.description ?? source.meta.name,
          ...(source.meta.version && { version: source.meta.version }),
        })),
      }
      preparedMarketFiles['.cursor-plugin/marketplace.json'] =
        `${JSON.stringify(market, null, 2)}\n`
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
          outDir: marketBaseDir,
        })
        for (const [relPath, content] of Object.entries(extraFiles)) {
          const normalized = normalizeRelativePath(relPath, 'marketplaceFile')
          preparedMarketFiles[normalized] = content
        }
      }
    }
  }

  const marketplaceFiles = Object.keys(preparedMarketFiles).sort()
  const manifest: BuildManifest = {
    version: BUILD_MANIFEST_VERSION,
    installApiVersion: INSTALL_API_VERSION,
    pluginName: primary.meta.name,
    ...(sources.length > 1 && { plugins: sources.map((s) => s.meta.name) }),
    ...(primary.meta.version && { pluginVersion: primary.meta.version }),
    sourceDir: sourceDirLabel,
    outDir: relOutDir,
    ...(marketplaceEnabled && { marketplace: true }),
    ...(marketplaceFiles.length > 0 && {
      marketplaceLocation: marketAtRoot ? 'root' : 'outDir',
      marketplaceFiles,
    }),
    targets: preparedTargets.map((item) => item.summary),
  }
  return commitBuild({
    manifest,
    preparedTargets,
    marketAtRoot,
    finalOutDir,
    preparedMarketFiles,
    repoRoot,
  })
}
