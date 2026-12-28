import {
  BUILD_MANIFEST_VERSION,
  INSTALL_API_VERSION,
  type BuildManifest,
  type BuildTargetSummary,
} from '@agentweave/protocol'
import { relative, resolve, sep } from 'node:path'
import { isMap, parseDocument } from 'yaml'
import { assertAdapterApiVersion, type UnifiedAdapter } from '../adapter.js'
import { OFFICIAL_ADAPTERS } from '../adapters/registry.js'
import { EmptyTargetPluginError } from '../compile/compile.js'
import { resolveTargetInstallPlan } from '../compile/install-plan.js'
import { resolveCompileSpec } from '../compile/targets.js'
import { AGENTWEAVE_SOURCE_DIR, normalizeRelativePath } from '../config.js'
import type { BuildTargetPlugin, CoreTree, PluginSource } from '../types.js'
import { commitBuild } from './build-commit.js'
import {
  applyCopyRules,
  applyExcludeRules,
  computeTreeIntegrity,
} from './build-files.js'
import {
  compileForAdapter,
  loadPluginProjectSources,
  ownerFromMeta,
  type BuildPluginProjectOptions,
} from './build-prepare.js'

export { computeTreeIntegrity } from './build-files.js'
export {
  loadPluginProjectSources,
  updatePluginProjectImports,
  type BuildPluginProjectOptions,
} from './build-prepare.js'

function skippedInstallMeta(
  targetId: string,
  adapter: BuildTargetPlugin | undefined,
  reason: string,
) {
  const unified = adapter as UnifiedAdapter | undefined
  return {
    targetName: unified?.name ?? targetId,
    method: 'unsupported' as const,
    ...(unified?.root && { root: unified.root }),
    ...(unified?.detectCommands?.length && {
      detectCommands: [...unified.detectCommands],
    }),
    ...(unified?.detectPaths?.length && {
      detectPaths: [...unified.detectPaths],
    }),
    supported: false,
    unsupportedReason: reason,
    steps: [],
  }
}

const MAX_SKILL_DESCRIPTION_LENGTH = 1024

function validatePluginSkillFrontmatter(source: PluginSource) {
  for (const skill of source.skills) {
    const encoded = skill.files['SKILL.md']
    if (!encoded) continue
    const text = Buffer.from(encoded, 'base64').toString('utf8')
    const header =
      /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text)?.[1]
    if (header === undefined) continue
    const doc = parseDocument(header, { prettyErrors: false })
    if (doc.errors.length) {
      throw new Error(
        `插件「${source.meta.name}」的 skills/${skill.id}/SKILL.md：YAML 元数据格式无效：${doc.errors[0].message}`,
      )
    }
    if (!isMap(doc.contents)) continue
    const description = doc.get('description')
    if (typeof description === 'string') {
      const length = [...description].length
      if (length > MAX_SKILL_DESCRIPTION_LENGTH) {
        throw new Error(
          `插件「${source.meta.name}」的 skills/${skill.id}/SKILL.md：description 最多 ${MAX_SKILL_DESCRIPTION_LENGTH} 个字符；当前 ${length} 个字符`,
        )
      }
    }
  }
}

export async function buildPluginProject(
  options: BuildPluginProjectOptions,
): Promise<BuildManifest> {
  const { repoRoot, sourceDirLabel, sources, primary, config } =
    await loadPluginProjectSources(options)
  const extraSpecs = options.extraTargets ?? {}
  const adapters = new Map<string, BuildTargetPlugin>()
  for (const adapter of OFFICIAL_ADAPTERS) {
    adapters.set(adapter.id, adapter)
  }
  for (const adapter of options.extraAdapters ?? []) {
    assertAdapterApiVersion(adapter as UnifiedAdapter)
    adapters.set(adapter.id, adapter)
  }
  for (const adapter of config.adapters) {
    assertAdapterApiVersion(adapter as UnifiedAdapter)
    adapters.set(adapter.id, adapter)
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
    tree: CoreTree | null
    summary: BuildTargetSummary
  }> = []
  const builtSourcesByTarget = new Map<string, PluginSource[]>()
  const skipErrors: string[] = []

  for (const source of sources) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(source.meta.name)) {
      throw new Error(`插件名称包含非法路径字符：${source.meta.name}`)
    }
    validatePluginSkillFrontmatter(source)
    for (const targetId of targetIds) {
      const relTargetDir = `${targetId}/${source.meta.name}`
      const plugin = adapters.get(targetId)
      let compiled: Awaited<ReturnType<typeof compileForAdapter>>
      try {
        compiled = await compileForAdapter(
          targetId,
          source,
          adapters,
          extraSpecs,
          options.compileOptions,
        )
      } catch (error) {
        if (error instanceof EmptyTargetPluginError) {
          const warnings = [
            ...new Set([
              ...(source.warnings ?? []),
              ...error.warnings,
              error.message,
            ]),
          ]
          skipErrors.push(error.message)
          preparedTargets.push({
            dir: relTargetDir,
            tree: null,
            summary: {
              targetId,
              pluginName: source.meta.name,
              dir: relTargetDir,
              files: 0,
              warnings,
              install: skippedInstallMeta(targetId, plugin, error.message),
            },
          })
          continue
        }
        throw error
      }
      if (config.copy.length) {
        await applyCopyRules(repoRoot, targetId, config.copy, compiled.tree)
      }
      if (config.exclude.length) {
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
      const warnings = [...new Set(compiled.warnings)]
      const install = await resolveTargetInstallPlan(
        targetId,
        source,
        plugin,
        warnings,
      )
      const fileCount = Object.keys(compiled.tree.files).length
      if (fileCount === 0 && !install.supported) {
        const reason = install.unsupportedReason ?? '插件中没有目标可用的组件'
        skipErrors.push(reason)
        preparedTargets.push({
          dir: relTargetDir,
          tree: null,
          summary: {
            targetId,
            pluginName: source.meta.name,
            dir: relTargetDir,
            files: 0,
            warnings,
            install,
          },
        })
        continue
      }
      const list = builtSourcesByTarget.get(targetId) ?? []
      list.push(source)
      builtSourcesByTarget.set(targetId, list)
      preparedTargets.push({
        dir: relTargetDir,
        tree: compiled.tree,
        summary: {
          targetId,
          pluginName: source.meta.name,
          dir: relTargetDir,
          files: fileCount,
          integrity: computeTreeIntegrity(compiled.tree.files),
          warnings,
          install,
        },
      })
    }
  }

  const emittedTargets = preparedTargets.filter(
    (
      item,
    ): item is { dir: string; tree: CoreTree; summary: BuildTargetSummary } =>
      item.tree !== null,
  )
  if (!emittedTargets.length) {
    throw new Error(skipErrors[0] ?? '插件中没有目标可用的组件')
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

    for (const targetId of targetIds) {
      const adapter = adapters.get(targetId)
      const builtSources = builtSourcesByTarget.get(targetId) ?? []
      if (
        builtSources.length &&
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
          ...(primary.meta.version && { version: primary.meta.version }),
          sourcePrefix: marketSourcePrefix,
          sources: builtSources,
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
    ...(primary.meta.protocolVersion !== undefined && {
      protocolVersion: primary.meta.protocolVersion,
    }),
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
    preparedTargets: emittedTargets,
    marketAtRoot,
    finalOutDir,
    preparedMarketFiles,
    repoRoot,
  })
}
