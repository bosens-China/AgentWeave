import { readFile } from 'node:fs/promises'
import { utf8Text } from '../central/validation.js'
import type { CliContext } from '../cli-io.js'
import { handleSyncCommand } from './sync.js'

async function upsertCentralRules(ctx: CliContext, text: string) {
  const { run } = ctx
  const overview = await run('overview', { checkDrift: false })
  const existing =
    overview.resources.find(
      (item) => item.kind === 'instructions' && item.id === 'agents',
    ) ?? overview.resources.find((item) => item.kind === 'instructions')

  if (existing) {
    const key = `${existing.kind}:${existing.id}`
    return run('save-resource', {
      resource: { ...existing, text },
      replace: true,
      revision: overview.resourceRevisions[key],
    })
  }
  return run('create-resource', {
    kind: 'instructions',
    id: 'agents',
    text,
  })
}

export async function handleRulesCommand(args: string[], ctx: CliContext) {
  const { values, run, print } = ctx
  const [sub, target] = args

  if (!sub || sub === 'show') {
    const overview = await run('overview', { checkDrift: false })
    const existing =
      overview.resources.find(
        (item) => item.kind === 'instructions' && item.id === 'agents',
      ) ?? overview.resources.find((item) => item.kind === 'instructions')
    if (values.json) {
      return print(
        existing
          ? {
              exists: true,
              key: `${existing.kind}:${existing.id}`,
              revision:
                overview.resourceRevisions[`${existing.kind}:${existing.id}`],
              text: existing.text ?? '',
              workspacePath: overview.workspacePath,
            }
          : {
              exists: false,
              key: 'instructions:agents',
              text: '',
              workspacePath: overview.workspacePath,
            },
      )
    }
    return print(existing?.text ?? '中央仓库尚未保存全局规则。')
  }

  if (sub === 'set') {
    let text: string | undefined
    if (values.file) {
      text = utf8Text(await readFile(values.file))
    } else if (values.text !== undefined) {
      text = values.text
    } else if (target !== undefined) {
      text = target
    }
    if (text === undefined) {
      throw new Error(
        '请提供规则内容：agentweave rules set --file FILE 或 --text TEXT',
      )
    }
    const saved = await upsertCentralRules(ctx, text)
    return print(values.json ? saved : '已保存全局规则到中央仓库。')
  }

  if (sub === 'import') {
    if (!target) {
      throw new Error(
        '请指定来源平台 ID（如 codex、cursor、claude、antigravity）：agentweave rules import <AGENT> [--save]',
      )
    }
    const result = await run('read-target-instructions', { targetId: target })
    if (!result.content && !result.rawContent) {
      if (values.json) return print({ ...result, saved: false })
      return print(`${target} 当前没有全局规则内容。`)
    }
    if (values.save) {
      const saved = await upsertCentralRules(ctx, result.content)
      return print(
        values.json
          ? { ...result, saved: true, resource: saved }
          : `已从 ${target} 导入全局规则并保存到中央仓库。`,
      )
    }
    return print(values.json ? { ...result, saved: false } : result.content)
  }

  if (sub === 'sync') {
    const targetFlags = values.target ?? []
    const syncCtx: CliContext =
      !targetFlags.length && !values.all
        ? { ...ctx, values: { ...values, all: true } }
        : ctx
    return handleSyncCommand(['instructions'], syncCtx)
  }

  throw new Error('未知的 rules 子命令，可选：show、set、import、sync。')
}
