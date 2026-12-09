import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildPluginProject } from './build/build.js'

const CORE_CLI_HELP = `agentweave-core — 跨平台 Agent 插件构建工具

用法：
  agentweave-core build [DIR] [--out DIR] [--target AGENT ...] [--version VER] [--marketplace|--no-marketplace] [--json]
      从插件源码（自动识别 DIR 下的 agentweave.config.* 与 agentweave/）
      构建各平台成品包与自描述安装清单 agentweave-build.json

选项：
  -t, --target AGENT   指定构建目标平台（可重复传入，如 -t cursor -t claude）
  --out DIR            构建输出目录（默认读取配置或仓库根目录 .）
  --version VER        覆盖本次构建的插件版本号（适合 CI 注入如 0.3.0+git.abc123）
  --marketplace        强制生成 marketplace 清单（outDir 为 . 时默认开启）
  --no-marketplace     禁用 marketplace 清单生成（outDir 非 . 时默认关闭）
  --json               以 JSON 格式输出构建清单
  -h, --help           显示帮助信息

安装已构建的成品包请使用独立安装器 CLI：
  npx @agentweave/install <仓库地址或构建目录> [--target AGENT ...] [--all]`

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
        marketplace: { type: 'boolean' },
        'no-marketplace': { type: 'boolean' },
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
    const from = resolve(cwd, positionals[0] ?? '.')
    const manifest = await buildPluginProject({
      from,
      outDir: values.out,
      targets: values.target,
      pluginVersion: values.version,
      marketplace,
    })
    if (values.json) {
      log(JSON.stringify(manifest, null, 2))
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
