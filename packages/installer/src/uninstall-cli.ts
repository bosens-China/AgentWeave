import type { OperationProgressReporter } from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { stdin as defaultStdin, stdout as defaultStdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import {
  CLI_HELP,
  parseTargetArgs,
  type RunInstallerCliOptions,
} from './cli.js'
import { createTerminalProgressReporter } from './progress.js'
import {
  inspectInstalledPluginTargets,
  uninstallPlugin,
  type UninstallPluginResult,
} from './uninstall.js'

export async function runUninstallCli(
  options: RunInstallerCliOptions = {},
): Promise<UninstallPluginResult | null> {
  const argv = options.argv ?? process.argv.slice(2)
  const home = resolve(options.home ?? homedir())
  const log = options.log ?? ((line: string) => console.log(line))
  const interactive =
    options.interactive ?? Boolean(defaultStdin.isTTY && defaultStdout.isTTY)

  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      target: { type: 'string', short: 't', multiple: true },
      all: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })

  if (values.help) {
    log(CLI_HELP)
    return null
  }

  const pluginArgs =
    positionals[0] === 'uninstall' ? positionals.slice(1) : positionals
  if (pluginArgs.length > 1) {
    throw new Error(
      `uninstall 一次仅支持指定一个插件名称，收到多余参数：${pluginArgs.slice(1).join(' ')}`,
    )
  }
  const pluginName = pluginArgs[0]?.trim()
  if (!pluginName) {
    throw new Error(
      '请提供要卸载的插件名称，例如：npx @agentweave/install uninstall <插件名>',
    )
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

  try {
    const explicitTargets = parseTargetArgs(values.target)
    const inspected = await inspectInstalledPluginTargets({
      pluginName,
      targets: explicitTargets.length ? explicitTargets : undefined,
      home,
      onProgress: report,
    })
    const detectedMatches = inspected.filter((item) => item.found)

    let chosenTargets: string[]
    if (explicitTargets.length) {
      chosenTargets = explicitTargets
    } else if (values.all) {
      chosenTargets = detectedMatches.map((item) => item.targetId)
    } else {
      if (!interactive || values.json) {
        throw new Error(
          `非交互环境下请使用 --target <平台> 或 --all 指定卸载平台${detectedMatches.length ? `（已检测到：${detectedMatches.map((item) => item.targetId).join('、')}）` : ''}`,
        )
      }
      if (!detectedMatches.length) {
        progress.stop()
        log(`未在任何支持的平台上检测到插件「${pluginName}」。`)
        return { pluginName, dryRun: values['dry-run'] === true, results: [] }
      }
      progress.stop()
      log(`检测到已安装插件「${pluginName}」的平台：`)
      detectedMatches.forEach((item, index) => {
        log(
          `  ${index + 1}. ${item.targetName} (${item.targetId})  [${item.removedItems.join(' + ')}]`,
        )
      })
      const answer = await ask(
        '输入要卸载的平台序号或 ID（逗号分隔如 1,2，输入 all 选全部，回车取消）：',
      )
      if (!answer) {
        log('已取消卸载。')
        return null
      }
      if (/^all$/i.test(answer)) {
        chosenTargets = detectedMatches.map((item) => item.targetId)
      } else {
        const tokens = [...new Set(answer.split(/[,，\s]+/u).filter(Boolean))]
        chosenTargets = [
          ...new Set(
            tokens.map((token) => {
              const num = Number(token)
              if (
                Number.isInteger(num) &&
                num >= 1 &&
                num <= detectedMatches.length
              ) {
                return detectedMatches[num - 1].targetId
              }
              const byId = detectedMatches.find(
                (item) => item.targetId === token,
              )
              if (byId) return byId.targetId
              throw new Error(`无效的目标选项：${token}`)
            }),
          ),
        ]
      }
    }

    const dryRun = values['dry-run'] === true
    if (!chosenTargets.length) {
      const empty: UninstallPluginResult = { pluginName, dryRun, results: [] }
      progress.stop()
      if (values.json) {
        log(JSON.stringify(empty, null, 2))
      } else {
        log(`未在任何支持的平台上检测到插件「${pluginName}」。`)
      }
      return empty
    }

    const preview = await uninstallPlugin({
      pluginName,
      targets: chosenTargets,
      home,
      dryRun: true,
      ...(dryRun && { onProgress: report }),
    })

    if (dryRun) {
      progress.stop()
      if (values.json) {
        log(JSON.stringify(preview, null, 2))
      } else {
        log('卸载预览（未修改文件）：')
        for (const item of preview.results) {
          if (!item.found) {
            log(
              `  - ${item.targetName} (${item.targetId})：未检测到 ${pluginName}`,
            )
          } else {
            log(
              `  - ${item.targetName} (${item.targetId})：${item.removedItems.join(' + ')} → ${item.paths.join(', ')}`,
            )
          }
          for (const w of item.warnings) log(`    提示  ${w}`)
        }
      }
      return preview
    }

    if (!values.yes) {
      if (!interactive || values.json) {
        throw new Error(
          '非交互环境执行卸载请传入 --yes（或使用 --dry-run 仅预览）',
        )
      }
      const actionable = preview.results.filter((item) => item.found)
      if (!actionable.length) {
        progress.stop()
        log(`所选平台上未检测到插件「${pluginName}」。`)
        return preview
      }
      progress.stop()
      for (const item of actionable) {
        log(
          `  × ${item.targetName} (${item.targetId})：${item.removedItems.join(' + ')} → ${item.paths.join(', ')}`,
        )
        for (const w of item.warnings) log(`    提示  ${w}`)
      }
      const ok = await ask(
        `确认从以上 ${actionable.length} 个平台卸载「${pluginName}」？[y/N] `,
      )
      if (!/^y(es)?$/i.test(ok)) {
        log('已取消卸载。')
        return null
      }
    }

    const applied = await uninstallPlugin({
      pluginName,
      targets: chosenTargets,
      home,
      dryRun: false,
      onProgress: report,
    })

    progress.stop()
    if (values.json) {
      log(JSON.stringify(applied, null, 2))
    } else {
      log(`已完成卸载（${applied.pluginName}）：`)
      for (const item of applied.results) {
        if (!item.found) {
          log(
            `  - ${item.targetName} (${item.targetId})：未检测到 ${pluginName}`,
          )
        } else {
          log(
            `  ✓ ${item.targetName} (${item.targetId})：已清理 ${item.removedItems.join(' + ')}`,
          )
        }
        for (const w of item.warnings) log(`    提示  ${w}`)
      }
    }
    return applied
  } finally {
    progress.stop()
  }
}
