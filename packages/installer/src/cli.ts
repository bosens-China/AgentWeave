import { InstallFailed, logInstallSummary } from './install-outcome.js'
import type {
  BuildInstallMethod,
  BuildTargetSummary,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { stdin as defaultStdin, stdout as defaultStdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { detectInstalledTarget } from './detect.js'
import {
  installFromBuildManifest,
  type InstallFromManifestResult,
} from './execute.js'
import { acquireInstallSource, loadBuildArtifacts } from './source.js'
import { runCleanupCli } from './cleanup-cli.js'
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

  if (positionals[0] === 'uninstall') {
    await runUninstallCli(options)
    return null
  }
  if (positionals[0] === 'cleanup') {
    await runCleanupCli(options)
    return null
  }

  const sourceArg = positionals[0]
  const acquired = await acquireInstallSource({
    source: sourceArg,
    cwd,
    ref: values.ref,
    release: values.release,
    asset: values.asset,
    interactive: interactive && !values.json,
    prompt: ask,
    log,
    fetchImpl: options.fetchImpl,
  })

  try {
    const { buildDir, manifest } = await loadBuildArtifacts(
      acquired.root,
      values.dir,
    )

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

    // Deduplicate targets across selected plugins and aggregate support/detection
    const targetInfoById = new Map<
      string,
      {
        summary: BuildTargetSummary
        detected: boolean
        supported: boolean
        targetName: string
        method: BuildInstallMethod
      }
    >()
    for (const entry of scopedTargets) {
      const plan = entry.install
      const supported = Boolean(plan?.supported)
      const existing = targetInfoById.get(entry.targetId)
      if (!existing) {
        const detected = await detectInstalledTarget(entry.targetId, plan, home)
        targetInfoById.set(entry.targetId, {
          summary: entry,
          detected,
          supported,
          targetName: plan?.targetName ?? entry.targetId,
          method: plan?.method ?? 'unsupported',
        })
        continue
      }
      const detected =
        existing.detected ||
        (await detectInstalledTarget(entry.targetId, plan, home))
      if (!existing.supported && supported) {
        targetInfoById.set(entry.targetId, {
          summary: entry,
          detected,
          supported: true,
          targetName: plan?.targetName ?? existing.targetName,
          method: plan?.method ?? existing.method,
        })
      } else if (detected !== existing.detected) {
        existing.detected = detected
      }
    }
    const targetList = [...targetInfoById.values()]

    const explicitTargets = parseTargetArgs(values.target)
    let chosenTargets: string[]

    if (explicitTargets.length) {
      chosenTargets = explicitTargets
    } else if (values.all) {
      chosenTargets = targetList
        .filter((item) => item.detected && item.supported)
        .map((item) => item.summary.targetId)
      if (!chosenTargets.length) {
        throw new Error(
          '未检测到任何本机已安装且支持声明式安装的目标平台，请使用 --target 显式指定',
        )
      }
    } else {
      if (!interactive || values.json) {
        throw new Error(
          `非交互环境下请使用 --target <平台> 或 --all 指定安装目标（可选：${targetList.map((item) => item.summary.targetId).join('、')}）`,
        )
      }
      const pluginLabel = manifest.plugins?.length
        ? manifest.plugins.join('、')
        : `${manifest.pluginName}${manifest.pluginVersion ? ` v${manifest.pluginVersion}` : ''}`
      log(`构建产物：${pluginLabel}`)
      log('可选目标平台：')
      targetList.forEach((item, index) => {
        const status = item.detected ? '已检测' : '未检测到'
        const supportHint = item.supported
          ? METHOD_LABEL[item.method]
          : '不支持自动安装'
        log(
          `  ${index + 1}. ${item.targetName} (${item.summary.targetId})  [${status} · ${supportHint}]`,
        )
      })
      const answer = await ask(
        '输入要安装的平台序号或 ID（逗号分隔如 1,3，输入 all 选全部已检测，回车取消）：',
      )
      if (!answer) {
        log('已取消安装。')
        return null
      }
      if (/^all$/i.test(answer)) {
        chosenTargets = targetList
          .filter((item) => item.detected && item.supported)
          .map((item) => item.summary.targetId)
        if (!chosenTargets.length) {
          chosenTargets = targetList
            .filter((item) => item.supported)
            .map((item) => item.summary.targetId)
        }
      } else {
        const tokens = [...new Set(answer.split(/[,，\s]+/u).filter(Boolean))]
        chosenTargets = [
          ...new Set(
            tokens.map((token) => {
              const num = Number(token)
              if (
                Number.isInteger(num) &&
                num >= 1 &&
                num <= targetList.length
              ) {
                return targetList[num - 1].summary.targetId
              }
              const byId = targetList.find(
                (item) => item.summary.targetId === token,
              )
              if (byId) return byId.summary.targetId
              throw new Error(`无效的目标选项：${token}`)
            }),
          ),
        ]
      }
    }

    const dryRun = values['dry-run'] === true
    const preview = await installFromBuildManifest({
      buildDir,
      manifest,
      targets: chosenTargets,
      plugins: values.plugin,
      home,
      dryRun: true,
      collectFailures: true,
    })

    if (dryRun || !preview.results.length) {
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
    })

    if (preview.failures)
      applied.failures = [...preview.failures, ...(applied.failures ?? [])]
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
    await acquired.cleanup()
  }
}
