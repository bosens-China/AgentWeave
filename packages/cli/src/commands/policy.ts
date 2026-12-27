import type { SyncPolicy } from '@agentweave/protocol'
import type { CliContext } from '../cli-io.js'

function formatPolicy(policy: SyncPolicy): string[] {
  const targetEntries = Object.entries(policy.targets)
  const resourceEntries = Object.entries(policy.resources)
  if (!targetEntries.length && !resourceEntries.length) {
    return ['当前未配置差异分发策略（所有资源默认全平台分发）。']
  }
  const lines: string[] = []
  if (targetEntries.length) {
    lines.push('平台黑名单（exclude）：')
    for (const [targetId, rule] of targetEntries) {
      if (rule.exclude?.length) {
        lines.push(`  - ${targetId}  排除 ${rule.exclude.join('、')}`)
      }
    }
  }
  if (resourceEntries.length) {
    lines.push('资源限定平台（only）：')
    for (const [key, rule] of resourceEntries) {
      if (rule.only?.length) {
        lines.push(`  - ${key}  仅分发到 ${rule.only.join('、')}`)
      }
    }
  }
  return lines
}

export async function handlePolicyCommand(args: string[], ctx: CliContext) {
  const { values, run, print } = ctx
  const [sub, ...rest] = args

  if (!sub || sub === 'show') {
    const policy = await run('get-sync-policy')
    return print(values.json ? policy : formatPolicy(policy))
  }

  if (sub === 'exclude') {
    const [targetId, ...entries] = rest
    if (!targetId) {
      throw new Error(
        '请指定目标平台，例如：agentweave policy exclude pi plugin:ponytail',
      )
    }
    if (values.clear) {
      const policy = await run('update-sync-policy', {
        action: 'exclude-clear',
        targetId,
      })
      return print(values.json ? policy : formatPolicy(policy))
    }
    if (!entries.length) {
      throw new Error(
        '请指定要排除的资源类型或资源键（如 mcp、plugin:ponytail），或传 --clear 清空。',
      )
    }
    const policy = await run('update-sync-policy', {
      action: values.remove ? 'exclude-remove' : 'exclude-add',
      targetId,
      entries,
    })
    return print(values.json ? policy : formatPolicy(policy))
  }

  if (sub === 'only') {
    const [resourceKey, ...targets] = rest
    if (!resourceKey) {
      throw new Error(
        '请指定资源键与允许的目标平台，例如：agentweave policy only plugin:codex-kit codex',
      )
    }
    if (values.clear) {
      const policy = await run('update-sync-policy', {
        action: 'only-clear',
        resourceKey,
      })
      return print(values.json ? policy : formatPolicy(policy))
    }
    if (!targets.length) {
      throw new Error(
        '请指定至少一个允许分发的目标平台，或传 --clear 恢复默认全平台分发。',
      )
    }
    const policy = await run('update-sync-policy', {
      action: 'only-set',
      resourceKey,
      targets,
    })
    return print(values.json ? policy : formatPolicy(policy))
  }

  throw new Error(`未知的 policy 子命令：${sub}（可选：show、exclude、only）。`)
}
