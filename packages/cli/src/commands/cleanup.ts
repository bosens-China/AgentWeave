import type { CliContext } from '../cli-io.js'

const REASON_LABEL: Record<string, string> = {
  'pi-old-package': 'Pi 旧版本摘要目录',
  'pending-record': '历史待清理残留',
  'stale-temp': '安装临时目录残留',
  'occupied-empty-dir': '旧版残留空目录',
}

function splitListArgs(raw?: string[]): string[] | undefined {
  if (!raw?.length) return undefined
  const parsed = [
    ...new Set(
      raw
        .flatMap((item) => item.split(/[,，]/u))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ]
  return parsed.length ? parsed : undefined
}

export async function handlePluginCommand(args: string[], ctx: CliContext) {
  const [sub, ...rest] = args
  if (sub !== 'cleanup') {
    throw new Error('未知 plugin 子命令，可用：agentweave plugin cleanup')
  }
  const targetIds = splitListArgs(
    ctx.values.target?.length ? ctx.values.target : rest,
  )
  const plugins = splitListArgs(ctx.values.plugin)
  const dryRun =
    ctx.values['dry-run'] === true ||
    (ctx.values.apply !== true && ctx.values.yes !== true)

  const preview = await ctx.run('inspect-plugin-cleanup', {
    ...(targetIds ? { targetIds } : {}),
    ...(plugins ? { plugins } : {}),
  })

  if (dryRun || !preview.items.length) {
    if (ctx.values.json) return ctx.print({ ...preview, dryRun })
    const lines: string[] = []
    for (const w of preview.warnings ?? []) lines.push(`提示  ${w}`)
    if (!preview.items.length) {
      lines.push('没有需要清理的已核实插件残留。')
      return ctx.print(lines.join('\n'))
    }
    lines.push(`预览待清理项（${preview.items.length} 项）：`)
    for (const item of preview.items) {
      lines.push(
        `  - ${item.targetName} (${item.targetId}) · ${item.pluginName} · ${REASON_LABEL[item.reason] ?? item.reason} → ${item.path}`,
      )
    }
    lines.push('提示  追加 --apply --yes 执行以上清理。')
    return ctx.print(lines.join('\n'))
  }

  const summary = preview.items
    .map(
      (item) =>
        `${item.targetName} (${item.targetId}) · ${item.pluginName} → ${item.path}`,
    )
    .join('\n')
  const ok = await ctx.confirm(
    `将清理以下 ${preview.items.length} 项已核实残留：\n${summary}\n确认删除？`,
  )
  if (!ok) {
    if (ctx.values.json) return ctx.print(preview)
    return ctx.print('已取消清理，未修改任何文件。')
  }

  const applied = await ctx.run('apply-plugin-cleanup', {
    ...(targetIds ? { targetIds } : {}),
    ...(plugins ? { plugins } : {}),
    dryRun: false,
  })
  if (ctx.values.json) return ctx.print(applied)
  const lines: string[] = []
  for (const w of applied.warnings ?? []) lines.push(`提示  ${w}`)
  lines.push(
    `清理完成（已清理 ${applied.cleanedCount} 项，仍被占用 ${applied.busyCount} 项，跳过 ${applied.skippedCount} 项）：`,
  )
  for (const item of applied.items) {
    const mark =
      item.status === 'cleaned' ? '✓' : item.status === 'busy' ? '!' : '-'
    lines.push(
      `  ${mark} ${item.targetName} (${item.targetId}) · ${item.pluginName} → ${item.path}${item.message ? `（${item.message}）` : ''}`,
    )
  }
  return ctx.print(lines.join('\n'))
}
