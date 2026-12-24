import {
  RELEASE_BUNDLE_FILE,
  type CompositionUpdateResult,
} from '@agentweave/protocol'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  buildPluginProject,
  updatePluginProjectImports,
} from './build/build.js'
import { packBuildArtifacts } from './build/pack.js'

const CORE_CLI_HELP = `agentweave-core — 跨平台 Agent 插件构建与聚合工具

用法：
  agentweave-core build [DIR] [--out DIR] [--target AGENT ...] [--version VER] [--update] [--override SRC=PATH ...] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]] [--json]
      从插件源码（自动识别 DIR 下的 agentweave.config.* 与 agentweave/，并按需拉取聚合 imports）
      构建各平台成品包与自描述安装清单 agentweave-build.json

  agentweave-core update [DIR] [SOURCE ...] [--source SRC ...] [--override SRC=PATH ...] [--json]
      刷新 agentweave.config.* 中声明的远程聚合导入源并更新锁文件 agentweave-lock.json

  agentweave-core pack [BUILD_DIR] [--out FILE] [--json]
      将已构建的产物目录打包为用于 GitHub Releases 分发的标准 .tar.gz 压缩包

选项：
  -t, --target AGENT     指定构建目标平台（可重复传入，如 -t cursor -t claude）
  -s, --source SRC       update 时仅刷新指定的上游导入源（可重复传入）
  --update               build 时强制重新解析并更新所有远程 imports 锁文件记录
  --override SRC=PATH    临时将上游导入源映射到本地目录进行跨仓联调（可重复传入）
  --out DIR|FILE         build 时指定构建输出目录；pack 时指定输出压缩包路径（默认 ./${RELEASE_BUNDLE_FILE}）
  --version VER          覆盖本次构建的插件版本号（适合 CI 注入如 0.3.0+git.abc123）
  --marketplace          强制生成 marketplace 清单（outDir 为 . 时默认开启）
  --no-marketplace       禁用 marketplace 清单生成（outDir 非 . 时默认关闭）
  --pack                 构建完成后打包生成 Release 分发压缩包（默认输出至 DIR/${RELEASE_BUNDLE_FILE}）
  --pack-out FILE        配合 --pack 指定压缩包输出路径
  --json                 以 JSON 格式输出结果
  -h, --help             显示帮助信息

安装已构建的成品包请使用独立安装器 CLI：
  npx @agentweave/install <仓库地址或构建目录或压缩包> [--target AGENT ...] [--all]`

export function parseOverridePairs(
  entries: string[] | undefined,
): Record<string, string> | undefined {
  if (!entries?.length) return undefined
  const out: Record<string, string> = {}
  for (const raw of entries) {
    const idx = raw.indexOf('=')
    if (idx <= 0 || idx === raw.length - 1) {
      throw new Error(`--override 格式应为 SOURCE=LOCAL_PATH，收到：「${raw}」`)
    }
    const key = raw.slice(0, idx).trim()
    const val = raw.slice(idx + 1).trim()
    if (!key || !val) {
      throw new Error(`--override 格式应为 SOURCE=LOCAL_PATH，收到：「${raw}」`)
    }
    out[key] = val
  }
  return out
}

export async function splitDirAndSources(
  cwd: string,
  positionals: string[],
): Promise<{ from: string; sources: string[] }> {
  if (!positionals.length) {
    return { from: cwd, sources: [] }
  }
  const firstCandidate = resolve(cwd, positionals[0])
  const info = await stat(firstCandidate).catch(() => null)
  if (info?.isDirectory()) {
    return { from: firstCandidate, sources: positionals.slice(1) }
  }
  if (
    positionals[0] === '.' ||
    positionals[0] === '..' ||
    positionals[0].startsWith('./') ||
    positionals[0].startsWith('../')
  ) {
    return { from: firstCandidate, sources: positionals.slice(1) }
  }
  return { from: cwd, sources: positionals }
}

export function formatUpdateSummaryLines(
  result: CompositionUpdateResult,
): string[] {
  if (!result.items.length) {
    return ['当前项目未配置 imports 上游导入源']
  }
  const lines: string[] = [
    result.updated
      ? `已更新聚合锁文件：${result.lockPath}`
      : `所有聚合导入源已是最新状态（${result.lockPath}）`,
  ]
  for (const item of result.items) {
    const ver = item.version ? ` v${item.version}` : ''
    const prevVer =
      item.previousVersion && item.previousVersion !== item.version
        ? `（原 v${item.previousVersion}）`
        : ''
    const stateLabel =
      item.status === 'added'
        ? '新增'
        : item.status === 'updated'
          ? '已更新'
          : item.status === 'local'
            ? '本地映射'
            : '无变更'
    lines.push(
      `  [${stateLabel}] ${item.source}${ver}${prevVer} · ${item.channel}`,
    )
  }
  return lines
}

export async function runCoreCli(
  argv: string[] = process.argv.slice(2),
  options?: {
    cwd?: string
    log?: (line: string) => void
  },
): Promise<void> {
  const log = options?.log ?? ((line: string) => console.log(line))
  const cwd = resolve(options?.cwd ?? process.cwd())
  const [command, ...rest] = argv

  if (
    !command ||
    command === 'help' ||
    command === '--help' ||
    command === '-h'
  ) {
    log(CORE_CLI_HELP)
    return
  }

  if (command === 'build') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        target: { type: 'string', short: 't', multiple: true },
        version: { type: 'string' },
        update: { type: 'boolean' },
        override: { type: 'string', multiple: true },
        marketplace: { type: 'boolean' },
        'no-marketplace': { type: 'boolean' },
        pack: { type: 'boolean' },
        'pack-out': { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
    if (values.help) {
      log(CORE_CLI_HELP)
      return
    }
    if (values.marketplace && values['no-marketplace']) {
      throw new Error('--marketplace 与 --no-marketplace 不能同时传入')
    }
    const marketplace = values.marketplace
      ? true
      : values['no-marketplace']
        ? false
        : undefined
    const overrides = parseOverridePairs(values.override)
    const from = resolve(cwd, positionals[0] ?? '.')
    const manifest = await buildPluginProject({
      from,
      outDir: values.out,
      targets: values.target,
      pluginVersion: values.version,
      marketplace,
      ...(values.update && { update: true }),
      ...(overrides && { overrides }),
    })
    const shouldPack = values.pack === true || Boolean(values['pack-out'])
    const packed = shouldPack
      ? await packBuildArtifacts({
          from: resolve(from, manifest.outDir),
          outFile: values['pack-out']
            ? resolve(cwd, values['pack-out'])
            : resolve(from, RELEASE_BUNDLE_FILE),
          ...(overrides && { overrides }),
        })
      : null
    if (values.json) {
      log(
        JSON.stringify(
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
          null,
          2,
        ),
      )
      return
    }
    log(
      `已构建插件 ${manifest.pluginName}${manifest.pluginVersion ? ` v${manifest.pluginVersion}` : ''} → ${manifest.outDir}`,
    )
    for (const item of manifest.targets) {
      const installState = item.install?.supported
        ? `可安装 · ${item.install.method}`
        : `未声明安装计划`
      log(
        `  ${item.targetId}  ${item.dir}（${item.files} 个文件 · ${installState}）`,
      )
      for (const w of item.warnings) log(`    提示  ${w}`)
    }
    if (manifest.marketplace) log('  已生成 marketplace 清单')
    if (packed) {
      const dedupeInfo = packed.deduplicated
        ? ` · 去重 ${packed.deduplicated.dedupedFiles}→${packed.deduplicated.uniqueBlobs} 份`
        : ''
      log(
        `  已打包 Release 归档：${packed.archivePath}（${packed.files} 个文件${dedupeInfo} · ${packed.bytes} 字节 · sha256:${packed.sha256.slice(0, 12)}）`,
      )
    }
    return
  }

  if (command === 'update') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        source: { type: 'string', short: 's', multiple: true },
        override: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
    if (values.help) {
      log(CORE_CLI_HELP)
      return
    }
    const { from, sources: posSources } = await splitDirAndSources(
      cwd,
      positionals,
    )
    const targetSources = [...posSources, ...(values.source ?? [])]
    const overrides = parseOverridePairs(values.override)
    const result = await updatePluginProjectImports({
      from,
      ...(targetSources.length && { sources: targetSources }),
      ...(overrides && { overrides }),
    })
    if (values.json) {
      log(JSON.stringify(result, null, 2))
      return
    }
    for (const line of formatUpdateSummaryLines(result)) {
      log(line)
    }
    return
  }

  if (command === 'pack') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        override: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
    if (values.help) {
      log(CORE_CLI_HELP)
      return
    }
    const from = resolve(cwd, positionals[0] ?? '.')
    const outFile = values.out
      ? resolve(cwd, values.out)
      : resolve(cwd, RELEASE_BUNDLE_FILE)
    const overrides = parseOverridePairs(values.override)
    const packed = await packBuildArtifacts({
      from,
      outFile,
      ...(overrides && { overrides }),
    })
    if (values.json) {
      log(
        JSON.stringify(
          {
            archivePath: packed.archivePath,
            buildDir: packed.buildDir,
            pluginName: packed.manifest.pluginName,
            pluginVersion: packed.manifest.pluginVersion,
            files: packed.files,
            bytes: packed.bytes,
            sha256: packed.sha256,
            ...(packed.deduplicated && { deduplicated: packed.deduplicated }),
          },
          null,
          2,
        ),
      )
      return
    }
    const dedupeInfo = packed.deduplicated
      ? ` · 去重 ${packed.deduplicated.dedupedFiles}→${packed.deduplicated.uniqueBlobs} 份`
      : ''
    log(
      `已打包 Release 归档：${packed.archivePath}（${packed.files} 个文件${dedupeInfo} · ${packed.bytes} 字节）`,
    )
    log(`  sha256: ${packed.sha256}`)
    return
  }

  if (command === 'install' || command === 'distribute') {
    throw new Error(
      '安装已构建的平台成品包已拆分为独立安装器，请运行：npx @agentweave/install <仓库地址或构建目录> [--target AGENT ...] [--all]',
    )
  }

  throw new Error(
    `未知子命令：${command}。请运行 agentweave-core build [DIR] 或 agentweave-core --help。`,
  )
}
