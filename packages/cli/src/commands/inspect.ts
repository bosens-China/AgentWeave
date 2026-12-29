import type { ResourceKind } from '@agentweave/protocol'
import type { CliContext } from '../cli-io.js'

const VALID_KINDS = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])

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

const STATUS_LABELS: Record<string, string> = {
  new: '新增',
  conflict: '差异',
  same: '一致',
}

function formatVersionTag(version?: string): string | undefined {
  const cleaned = version?.trim().replace(/^v+/iu, '')
  return cleaned ? `v${cleaned}` : undefined
}

export async function handleInspectCommand(args: string[], ctx: CliContext) {
  const { values, run, print } = ctx
  const kinds = parseKinds(values.kind)
  const targetIds = values.target?.length
    ? [...new Set([...values.target, ...args])]
    : args.length
      ? [...new Set(args)]
      : undefined
  const result = await run('inspect', {
    ...(targetIds?.length && { targetIds }),
    ...(kinds?.length && { kinds }),
    ...(values.all && { all: true }),
  })
  if (values.json) {
    if (values.raw) return print(result)
    return print({
      ...result,
      instructions: result.instructions.map(
        ({ rawContent, personalContent: _p, pluginBlocks, ...rest }) => ({
          ...rest,
          lineCount: rest.exists ? rawContent.split(/\r?\n/u).length : 0,
          pluginBlocks: pluginBlocks.map(
            ({ content: _c, ...blockRest }) => blockRest,
          ),
        }),
      ),
      hooks: result.hooks.map(({ rawContent: _raw, ...rest }) => rest),
    })
  }

  const lines: string[] = []
  lines.push(
    `中央仓库 ${result.workspacePath}  已检测 Agent：${result.targets.map((t) => t.id).join('、') || '无'}`,
  )
  if (
    !values.all &&
    (result.filtered.builtin > 0 || result.filtered.account > 0)
  ) {
    lines.push(
      `已默认过滤：内置 ${result.filtered.builtin} 项、账号同步 ${result.filtered.account} 项（传入 --all 查看全部）`,
    )
  }
  for (const warning of result.warnings) lines.push(`提示  ${warning}`)

  if (!result.items.length) {
    lines.push('未发现符合条件的本机资源。')
  } else {
    for (const item of result.items) {
      const originTag =
        item.managedBy === 'builtin'
          ? '内置'
          : item.managedBy === 'account'
            ? '账号同步'
            : item.managedBy === 'unverified-bundle'
              ? '未核实内置'
              : undefined
      const meta = [
        formatVersionTag(item.version),
        item.format,
        item.mcpTransport,
        item.mcpEndpoint,
      ]
        .filter(Boolean)
        .join(' · ')
      lines.push(
        [
          item.id.slice(0, 8),
          item.kind,
          `${item.resourceId}${item.name !== item.resourceId ? ` (${item.name})` : ''}`,
          STATUS_LABELS[item.status] ?? item.status,
          item.readers.join('、'),
          originTag,
          meta || undefined,
          item.physicalPath,
        ]
          .filter(Boolean)
          .join('  '),
      )
    }
  }

  for (const file of result.instructions) {
    const orphanCount = file.pluginBlocks.filter(
      (b) => b.status === 'orphaned',
    ).length
    if (file.exists && orphanCount > 0) {
      lines.push(
        `规则残留  ${file.targetId}  ${file.path}  ${orphanCount} 个孤立插件规则区块`,
      )
    }
  }

  for (const hook of result.hooks) {
    if (hook.error) {
      lines.push(`Hooks异常  ${hook.targetId}  ${hook.path}  ${hook.error}`)
    } else if (hook.exists && hook.commandCount > 0) {
      lines.push(
        `Hooks  ${hook.targetId}  ${hook.events.join('、')}（${hook.commandCount} 条）  ${hook.path}`,
      )
    }
  }

  for (const issue of result.issues) {
    lines.push(
      `异常  ${issue.id.slice(0, 8)}  ${issue.kind}  ${issue.targetId}  ${issue.name ?? issue.kind}  ${issue.reason}`,
    )
  }

  return print(lines)
}
