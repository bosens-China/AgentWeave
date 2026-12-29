import {
  buildPluginProject,
  formatUpdateSummaryLines,
  packBuildArtifacts,
  parseOverridePairs,
  splitDirAndSources,
  updatePluginProjectImports,
  type BuildTargetPlugin,
} from '@agentweave/core'
import { RELEASE_BUNDLE_FILE } from '@agentweave/protocol'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadExternalAdaptersWithDiagnostics } from '../adapters/external/external.js'
import type { CliContext } from '../cli-io.js'

async function loadCliExtraAdapters(ctx: CliContext) {
  const repositoryRoot = resolve(
    ctx.values.root ??
      process.env.AGENTWEAVE_HOME ??
      join(homedir(), 'AgentWeave'),
  )
  const { adapters: externalAdapters, diagnostics } =
    await loadExternalAdaptersWithDiagnostics(repositoryRoot)
  const extraAdapters: BuildTargetPlugin[] = externalAdapters
    .filter(
      ({ config, pluginDriver }) =>
        config.pluginSpec ||
        pluginDriver?.compile ||
        pluginDriver?.buildInstallPlan,
    )
    .map(({ config, pluginDriver }) => ({ ...config, ...pluginDriver }))
  return { extraAdapters, diagnostics }
}

export async function handleBuildCommand(
  args: string[],
  ctx: CliContext,
): Promise<void> {
  const from = args[0] ?? ctx.values.from ?? '.'
  const { extraAdapters, diagnostics } = await loadCliExtraAdapters(ctx)

  if (ctx.values.marketplace && ctx.values['no-marketplace']) {
    throw new Error('--marketplace 与 --no-marketplace 不能同时传入')
  }
  const marketplace = ctx.values.marketplace
    ? true
    : ctx.values['no-marketplace']
      ? false
      : undefined
  const overrides = parseOverridePairs(ctx.values.override)

  const manifest = await buildPluginProject({
    from,
    outDir: ctx.values.out,
    targets: ctx.values.target,
    pluginVersion: ctx.values['plugin-version'],
    marketplace,
    extraAdapters,
    ...(ctx.values.update && { update: true }),
    ...(overrides && { overrides }),
  })

  const shouldPack = ctx.values.pack === true || Boolean(ctx.values['pack-out'])
  const packed = shouldPack
    ? await packBuildArtifacts({
        from: resolve(from, manifest.outDir),
        outFile: ctx.values['pack-out']
          ? resolve(ctx.values['pack-out'])
          : resolve(from, RELEASE_BUNDLE_FILE),
        ...(overrides && { overrides }),
      })
    : null

  if (ctx.values.json) {
    ctx.print(
      packed
        ? {
            ...manifest,
            pack: {
              archivePath: packed.archivePath,
              files: packed.files,
              bytes: packed.bytes,
              sha256: packed.sha256,
              ...(packed.deduplicated && {
                deduplicated: packed.deduplicated,
              }),
            },
          }
        : manifest,
    )
    return
  }

  for (const diag of diagnostics) {
    ctx.print(`提示  外部适配器 ${diag.source} 加载失败：${diag.error}`)
  }
  const normalizedVersion = manifest.pluginVersion?.trim().replace(/^v+/iu, '')
  ctx.print(
    `已构建插件 ${manifest.pluginName}${normalizedVersion ? ` v${normalizedVersion}` : ''} → ${manifest.outDir}`,
  )
  for (const target of manifest.targets) {
    ctx.print(`  ${target.targetId}  ${target.dir}（${target.files} 个文件）`)
    for (const warning of target.warnings) {
      ctx.print(`    提示  ${warning}`)
    }
  }
  if (manifest.marketplace) {
    ctx.print('  已生成 marketplace 清单')
  }
  if (packed) {
    const dedupeInfo = packed.deduplicated
      ? ` · 去重 ${packed.deduplicated.dedupedFiles}→${packed.deduplicated.uniqueBlobs} 份`
      : ''
    ctx.print(
      `  已打包 Release 归档：${packed.archivePath}（${packed.files} 个文件${dedupeInfo} · ${packed.bytes} 字节 · sha256:${packed.sha256.slice(0, 12)}）`,
    )
  }
}

export async function handleUpdateCommand(
  args: string[],
  ctx: CliContext,
): Promise<void> {
  const { extraAdapters } = await loadCliExtraAdapters(ctx)
  const { from, sources: posSources } = ctx.values.from
    ? { from: resolve(process.cwd(), ctx.values.from), sources: args }
    : await splitDirAndSources(process.cwd(), args)
  const targetSources = [...posSources, ...(ctx.values.source ?? [])]
  const overrides = parseOverridePairs(ctx.values.override)
  const result = await updatePluginProjectImports({
    from,
    extraAdapters,
    ...(targetSources.length && { sources: targetSources }),
    ...(overrides && { overrides }),
  })
  if (ctx.values.json) {
    ctx.print(result)
    return
  }
  for (const line of formatUpdateSummaryLines(result)) {
    ctx.print(line)
  }
}

export async function handlePackCommand(
  args: string[],
  ctx: CliContext,
): Promise<void> {
  const from = resolve(args[0] ?? ctx.values.from ?? '.')
  const outFile = ctx.values.out
    ? resolve(ctx.values.out)
    : resolve(RELEASE_BUNDLE_FILE)
  const overrides = parseOverridePairs(ctx.values.override)
  const packed = await packBuildArtifacts({
    from,
    outFile,
    ...(overrides && { overrides }),
  })
  if (ctx.values.json) {
    ctx.print({
      archivePath: packed.archivePath,
      buildDir: packed.buildDir,
      pluginName: packed.manifest.pluginName,
      pluginVersion: packed.manifest.pluginVersion,
      files: packed.files,
      bytes: packed.bytes,
      sha256: packed.sha256,
      ...(packed.deduplicated && { deduplicated: packed.deduplicated }),
    })
    return
  }
  const dedupeInfo = packed.deduplicated
    ? ` · 去重 ${packed.deduplicated.dedupedFiles}→${packed.deduplicated.uniqueBlobs} 份`
    : ''
  ctx.print(
    `已打包 Release 归档：${packed.archivePath}（${packed.files} 个文件${dedupeInfo} · ${packed.bytes} 字节）`,
  )
  ctx.print(`  sha256: ${packed.sha256}`)
}
