import { InstallFailed, logInstallSummary } from './install-outcome.js'
import type {
  BuildInstallMethod,
  OperationProgressReporter,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { stdin as defaultStdin, stdout as defaultStdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import {
  collectDetectedTargets,
  detectedInstallTargets,
  promptForInstallTargets,
} from './cli-targets.js'
import { runCleanupCli } from './cleanup-cli.js'
import {
  installFromBuildManifest,
  type InstallFromManifestResult,
} from './execute.js'
import {
  createTerminalProgressReporter,
  type TerminalProgressStream,
} from './progress.js'
import { acquireInstallSource, loadOrRecoverBuildArtifacts } from './source.js'
import { runUninstallCli } from './uninstall-cli.js'

export { runCleanupCli, runUninstallCli }

export const CLI_HELP = `agentweave-install — AgentWeave 成品包全局安装与卸载器

用法：
  npx @agentweave/install <仓库地址、构建目录或 .tar.gz 归档> [选项]
  npx @agentweave/install uninstall <插件名> [选项]
  npx @agentweave/install cleanup [选项]

示例：
  npx @agentweave/install owner/my-agent-plugin --all -y
  npx @agentweave/install owner/my-agent-plugin --ref dist --all -y
  npx @agentweave/install owner/my-agent-plugin --release --ref v1.0.0 --all -y
  npx @agentweave/install ./agentweave-dist.tar.gz -t cursor,antigravity --dry-run
  npx @agentweave/install uninstall my-agent-plugin --all -y
  npx @agentweave/install uninstall my-agent-plugin -t codex,claude --dry-run
  npx @agentweave/install cleanup --all --dry-run
  npx @agentweave/install cleanup --all -y

选项：
  -t, --target AGENT   指定要安装/卸载的平台（可重复传入或用逗号分隔）
  --all                安装到全部已检测且支持的平台，或从全部已检测到该插件的平台卸载
  -p, --plugin NAME    多插件构建产物中仅安装指定插件（可重复传入）
  --dir SUBDIR         指定构建产物所在子目录（默认自动识别根目录或 dist/）
  --ref REF            远程仓库分支或标签（配合 --release 时指定 Release 标签）
  --release            强制从 GitHub Releases 拉取成品包（不传 --ref 时取最新正式版）
  --asset FILE         在 Release 模式下指定要安装的资产文件名
  --dry-run            仅预览将写入/清理的全局路径，不修改文件
  -y, --yes            跳过确认直接执行（非交互环境或 CI 使用）
  --json               以 JSON 格式输出结果
  -h, --help           显示帮助信息`

const METHOD_LABEL: Record<BuildInstallMethod, string> = {
  'native-cli': '原生 CLI 插件',
  package: '完整插件包',
  partial: '部分插件 + 其余拆包',
  unpack: '拆包安装 Skills / MCP',
  unsupported: '不支持声明式安装',
}

export type RunInstallerCliOptions = {
  argv?: string[]
  cwd?: string
  home?: string
  interactive?: boolean
  prompt?: (question: string) => Promise<string>
  log?: (line: string) => void
  fetchImpl?: typeof fetch
  retryDelaysMs?: readonly number[]
  progressStream?: TerminalProgressStream
  progressTty?: boolean
  onProgress?: OperationProgressReporter
}

export function parseTargetArgs(raw?: string[]): string[] {
  if (!raw?.length) return []
  return [
    ...new Set(
      raw
        .flatMap((item) => item.split(/[,，]/u))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ]
}

export async function runInstallerCli(
  options: RunInstallerCliOptions = {},
): Promise<InstallFromManifestResult | null> {
  const argv = options.argv ?? process.argv.slice(2)
  const cwd = resolve(options.cwd ?? process.cwd())
  const home = resolve(options.home ?? homedir())
  const log = options.log ?? ((line: string) => console.log(line))
  const interactive =
    options.interactive ?? Boolean(defaultStdin.isTTY && defaultStdout.isTTY)

  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      target: { type: 'string', short: 't', multiple: true },
      plugin: { type: 'string', short: 'p', multiple: true },
      dir: { type: 'string' },
      ref: { type: 'string' },
      release: { type: 'boolean' },
      asset: { type: 'string' },
      all: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help || !positionals.length) {
    log(CLI_HELP)
    return null
  }

  if (positionals[0] === 'uninstall') {
    await runUninstallCli(options)
    return null
  }
  if (positionals[0] === 'cleanup') {
    await runCleanupCli(options)
    return null
  }

  const ask =
    options.prompt ??
    (async (question: string) => {
      const rl = createInterface({
        input: defaultStdin,
        output: defaultStdout,
      })
      try {
        return (await rl.question(question)).trim()
      } finally {
        rl.close()
      }
    })

  const progress = createTerminalProgressReporter({
    stream: options.progressStream,
    tty: options.progressTty,
    json: Boolean(values.json),
  })
  const report: OperationProgressReporter = (event) => {
    progress.report(event)
    options.onProgress?.(event)
  }

  let acquired: Awaited<ReturnType<typeof acquireInstallSource>> | null = null
  try {
    acquired = await acquireInstallSource({
      source: positionals[0],
      cwd,
      ref: values.ref,
      release: values.release,
      asset: values.asset,
      interactive: interactive && !values.json,
      prompt: ask,
      log,
      fetchImpl: options.fetchImpl,
      retryDelaysMs: options.retryDelaysMs,
      onProgress: report,
    })

    const recovered = await loadOrRecoverBuildArtifacts({
      acquired,
      subDir: values.dir,
      interactive: interactive && !values.json,
      prompt: ask,
      log,
      fetchImpl: options.fetchImpl,
      retryDelaysMs: options.retryDelaysMs,
      onProgress: report,
    })
    acquired = recovered.acquired
    const { buildDir, manifest } = recovered.artifacts

    const pluginFilter = values.plugin?.length
      ? new Set(values.plugin.map((p) => p.trim()).filter(Boolean))
      : null
    const scopedTargets = pluginFilter
      ? manifest.targets.filter((entry) =>
          pluginFilter.has(entry.pluginName ?? manifest.pluginName),
        )
      : manifest.targets
    if (!scopedTargets.length) {
      throw new Error('按指定的插件筛选后没有可安装的构建产物')
    }

    const detectStartedAt = Date.now()
    report({
      phase: 'detect',
      status: 'start',
      message: '正在检测本机已安装平台',
    })
    const targetList = await collectDetectedTargets(scopedTargets, home)
    report({
      phase: 'detect',
      status: 'success',
      message: `已检测 ${targetList.filter((item) => item.detected).length} 个平台`,
      durationMs: Date.now() - detectStartedAt,
    })

    const explicitTargets = parseTargetArgs(values.target)
    let chosenTargets: string[]

    if (explicitTargets.length) {
      chosenTargets = explicitTargets
    } else if (values.all) {
      chosenTargets = detectedInstallTargets(targetList)
    } else {
      if (!interactive || values.json) {
        throw new Error(
          `非交互环境下请使用 --target <平台> 或 --all 指定安装目标（可选：${targetList.map((item) => item.summary.targetId).join('、')}）`,
        )
      }
      progress.stop()
      const selected = await promptForInstallTargets({
        manifest,
        targetList,
        methodLabel: METHOD_LABEL,
        log,
        ask,
      })
      if (!selected) return null
      chosenTargets = selected
    }

    const dryRun = values['dry-run'] === true
    const planStartedAt = Date.now()
    report({
      phase: 'plan',
      status: 'start',
      message: '正在规划安装步骤',
    })
    const preview = await installFromBuildManifest({
      buildDir,
      manifest,
      targets: chosenTargets,
      plugins: values.plugin,
      home,
      dryRun: true,
      collectFailures: true,
    })
    report({
      phase: 'plan',
      status: 'success',
      message: `已生成安装计划（${preview.results.length} 项）`,
      durationMs: Date.now() - planStartedAt,
    })

    if (dryRun || !preview.results.length) {
      progress.stop()
      if (values.json) {
        log(JSON.stringify(preview, null, 2))
      } else {
        logInstallSummary(preview, { dryRun, methodLabel: METHOD_LABEL, log })
      }
      if (preview.failures) throw new InstallFailed(preview)
      return preview
    }

    if (!values.yes) {
      if (!interactive || values.json) {
        throw new Error(
          '非交互环境执行写入请传入 --yes（或使用 --dry-run 仅预览）',
        )
      }
      progress.stop()
      for (const item of preview.results) {
        log(
          `  → ${item.targetName} (${item.pluginName} · ${METHOD_LABEL[item.method]})：${item.paths.join(', ')}`,
        )
        for (const w of item.warnings) log(`    提示  ${w}`)
      }
      for (const failure of preview.failures ?? [])
        log(
          `  跳过 ${failure.targetId} · ${failure.pluginName} ${failure.message}`,
        )
      const ok = await ask(
        `确认写入以上 ${preview.results.length} 项全局安装？[y/N] `,
      )
      if (!/^y(es)?$/i.test(ok)) {
        log('已取消安装。')
        return null
      }
    }

    // 只执行预览成功的目标，避免确认后重新尝试被跳过的步骤。
    const allowed = manifest.targets.filter(
      (t) =>
        !preview.failures?.some(
          (f) =>
            f.targetId === t.targetId &&
            f.pluginName === (t.pluginName ?? manifest.pluginName),
        ),
    )
    const applied = await installFromBuildManifest({
      buildDir,
      manifest: { ...manifest, targets: allowed },
      targets: preview.results.map((r) => r.targetId),
      plugins: values.plugin,
      home,
      dryRun: false,
      collectFailures: true,
      onProgress: report,
    })

    if (preview.failures)
      applied.failures = [...preview.failures, ...(applied.failures ?? [])]
    progress.stop()
    if (values.json) {
      log(JSON.stringify(applied, null, 2))
    } else {
      logInstallSummary(applied, {
        dryRun: false,
        methodLabel: METHOD_LABEL,
        log,
      })
    }

    if (applied.failures) throw new InstallFailed(applied)
    return applied
  } finally {
    progress.stop()
    if (acquired) await acquired.cleanup()
  }
}
