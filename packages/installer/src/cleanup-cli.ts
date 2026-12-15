import {
  applyPluginCleanup,
  inspectPluginCleanup,
} from '@agentweave/protocol/node'
import type { PluginCleanupResult } from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { stdin as defaultStdin, stdout as defaultStdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { CLI_HELP, parseTargetArgs, type RunInstallerCliOptions } from './cli.js'

const REASON_LABEL: Record<string, string> = {
  'pi-old-package': 'Pi 旧版本摘要目录',
  'pending-record': '历史待清理残留',
  'stale-temp': '安装临时目录残留',
  'occupied-empty-dir': '旧版残留空目录',
}

export async function runCleanupCli(
  options: RunInstallerCliOptions = {},
): Promise<PluginCleanupResult | null> {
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
      plugin: { type: 'string', short: 'p', multiple: true },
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

  const extra =
    positionals[0] === 'cleanup' ? positionals.slice(1) : positionals
  if (extra.length) {
    throw new Error(
      `cleanup 不接受多余的位置参数：${extra.join(' ')}（请使用 -t/--target 或 -p/--plugin 过滤）`,
    )
  }

  const targetIds = parseTargetArgs(values.target)
  const plugins = parseTargetArgs(values.plugin)
  const dryRun = values['dry-run'] === true

  const preview = await inspectPluginCleanup({
    home,
    ...(targetIds.length ? { targetIds } : {}),
    ...(plugins.length ? { plugins } : {}),
  })

  if (dryRun || !preview.items.length) {
    if (values.json) {
      log(JSON.stringify(preview, null, 2))
    } else {
      for (const w of preview.warnings ?? []) log(`提示  ${w}`)
      if (!preview.items.length) {
        log('没有需要清理的已核实插件残留。')
      } else {
        log(`预览待清理项（${preview.items.length} 项）：`)
        for (const item of preview.items) {
          log(
            `  - ${item.targetName} (${item.targetId}) · ${item.pluginName} · ${REASON_LABEL[item.reason] ?? item.reason} → ${item.path}`,
          )
        }
      }
    }
    return preview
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

  if (!values.yes) {
    if (!interactive || values.json) {
      throw new Error(
        '非交互环境或 --json 模式下请使用 --yes 确认清理，或使用 --dry-run 仅预览待清理项',
      )
    }
    for (const w of preview.warnings ?? []) log(`提示  ${w}`)
    log(`将清理以下 ${preview.items.length} 项已核实残留：`)
    for (const item of preview.items) {
      log(
        `  - ${item.targetName} (${item.targetId}) · ${item.pluginName} · ${REASON_LABEL[item.reason] ?? item.reason} → ${item.path}`,
      )
    }
    const ok = await ask(`确认删除以上 ${preview.items.length} 项？[y/N] `)
    if (!['y', 'yes'].includes(ok.toLowerCase())) {
      log('已取消清理，未修改任何文件。')
      return null
    }
  }

  const applied = await applyPluginCleanup({
    home,
    ...(targetIds.length ? { targetIds } : {}),
    ...(plugins.length ? { plugins } : {}),
    dryRun: false,
  })

  if (values.json) {
    log(JSON.stringify(applied, null, 2))
  } else {
    for (const w of applied.warnings ?? []) log(`提示  ${w}`)
    log(
      `清理完成（已清理 ${applied.cleanedCount} 项，仍被占用 ${applied.busyCount} 项，跳过 ${applied.skippedCount} 项）：`,
    )
    for (const item of applied.items) {
      const mark =
        item.status === 'cleaned' ? '✓' : item.status === 'busy' ? '!' : '-'
      log(
        `  ${mark} ${item.targetName} (${item.targetId}) · ${item.pluginName} → ${item.path}${item.message ? `（${item.message}）` : ''}`,
      )
    }
  }
  return applied
}
