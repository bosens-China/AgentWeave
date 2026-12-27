import type { PruneItem, ResourceKind } from '@agentweave/protocol'
import type { CliContext } from '../cli-io.js'

const VALID_KINDS = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])

const REASON_LABELS: Record<PruneItem['reason'], string> = {
  'not-in-store': '不在中央仓库',
  'plugin-shadowed-skill': '被已安装插件遮蔽',
  'orphaned-rule-block': '孤立插件规则区块',
  excluded: '受分发策略排除',
}

function parseKinds(raw?: string[]): ResourceKind[] | undefined {
  if (!raw?.length) return undefined
  const kinds = [
    ...new Set(
      raw
        .flatMap((entry) => entry.split(/[,，]/u))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ]
  for (const kind of kinds) {
    if (!VALID_KINDS.has(kind as ResourceKind)) {
      throw new Error(
        `未知的资源类型：${kind}（可选：skill、mcp、instructions、plugin）。`,
      )
    }
  }
  return kinds.length ? (kinds as ResourceKind[]) : undefined
}

function formatPruneItem(item: PruneItem): string {
  const tags = [
    REASON_LABELS[item.reason],
    item.shared ? '共享池' : undefined,
    item.isSymlink ? '仅解除软链接' : undefined,
    item.willDeleteFile ? '空文件将移除' : undefined,
  ].filter(Boolean)
  return `  - ${item.targetId}  ${item.kind}:${item.id}  ${tags.join(' · ')}  ${item.path}`
}

export async function handlePruneCommand(args: string[], ctx: CliContext) {
  const { values, run, print, confirm } = ctx
  const kinds = parseKinds(values.kind)
  const keys = values.resource?.length
    ? [...new Set(values.resource)]
    : undefined
  const rawTargets = [...(values.target ?? []), ...args].filter(Boolean)
  const targetIds = rawTargets.length ? [...new Set(rawTargets)] : undefined
  const allTargets = !targetIds?.length

  const request = {
    ...(targetIds?.length ? { targetIds } : {}),
    ...(allTargets && { allTargets: true }),
    ...(kinds?.length && { kinds }),
    ...(keys?.length && { keys }),
    ...(values['clean-shared'] && { cleanShared: true }),
  }

  const plan = await run('preview-prune', request)
  const applyMode = values.apply === true && values['dry-run'] !== true

  if (!applyMode || !plan.items.length) {
    if (values.json) return print(plan)
    const lines: string[] = []
    for (const warning of plan.warnings) lines.push(`提示  ${warning}`)
    if (!plan.items.length) {
      lines.push('没有需要清理的冗余项。')
    } else {
      lines.push(
        `预览待清理项（${plan.items.length} 项${plan.unifiedSharedPool ? '，含共享技能池 ~/.agents/skills/' : ''}）：`,
      )
      for (const item of plan.items) lines.push(formatPruneItem(item))
      lines.push('提示  追加 --apply --yes 执行以上清理。')
    }
    for (const skip of plan.skipped) {
      if (skip.reason === 'builtin' || skip.reason === 'account') continue
      lines.push(
        `保留  ${skip.targetId}  ${skip.key}  ${skip.message}  ${skip.path}`,
      )
    }
    return print(lines)
  }

  if (!values.json) {
    const lines = [
      `将清理以下 ${plan.items.length} 项冗余资源：`,
      ...plan.items.map(formatPruneItem),
    ]
    print(lines)
  }

  const ok = await confirm(`确认删除以上 ${plan.items.length} 项冗余资源？`)
  if (!ok) {
    if (values.json) return print(plan)
    return print('已取消清理，未修改任何文件。')
  }

  const result = await run('apply-prune', {
    ...request,
    revision: plan.revision,
  })
  if (result.failed.length) process.exitCode = 1
  if (values.json) return print(result)

  const lines: string[] = []
  for (const warning of result.warnings) lines.push(`提示  ${warning}`)
  lines.push(
    `清理完成（已删除 ${result.removed.length} 项${result.failed.length ? `，失败 ${result.failed.length} 项` : ''}）：`,
  )
  for (const item of result.removed) {
    lines.push(`  ✓ ${item.targetId}  ${item.kind}:${item.id}  ${item.path}`)
  }
  for (const item of result.failed) {
    lines.push(
      `  ✗ ${item.targetId}  ${item.kind}:${item.id}  ${item.error}  ${item.path}`,
    )
  }
  return print(lines)
}
