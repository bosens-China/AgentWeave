import { BUILTIN_TARGET_IDS } from '@agentweave/core'
import type { SyncPolicy } from '@agentweave/protocol'
import type { CliContext } from '../cli-io.js'

const VALID_KINDS = new Set(['skill', 'mcp', 'instructions', 'plugin'])

function formatPolicy(policy: SyncPolicy, warnings: string[] = []): string[] {
  const lines = warnings.map((w) => `提示  ${w}`)
  const targetEntries = Object.entries(policy.targets)
  const resourceEntries = Object.entries(policy.resources)
  if (!targetEntries.length && !resourceEntries.length) {
    lines.push('当前未配置差异分发策略（所有资源默认全平台分发）。')
    return lines
  }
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

function outputPolicy(ctx: CliContext, policy: SyncPolicy, warnings: string[]) {
  if (ctx.values.json) {
    return ctx.print(warnings.length ? { ...policy, warnings } : policy)
  }
  return ctx.print(formatPolicy(policy, warnings))
}

async function knownContext(ctx: CliContext) {
  const [overview, current] = await Promise.all([
    ctx.run('overview', { checkDrift: false }),
    ctx.run('get-sync-policy'),
  ])
  const knownTargets = new Set<string>([
    ...BUILTIN_TARGET_IDS,
    ...overview.targets.map((t) => t.id.toLowerCase()),
  ])
  const knownResources = new Set<string>(
    overview.resources.map((r) =>
      r.kind === 'mcp' ? `mcp:${r.id}` : `${r.kind}:${r.id.toLowerCase()}`,
    ),
  )
  return { current, knownTargets, knownResources }
}

function canonicalEntry(entry: string): string {
  const trimmed = entry.trim()
  if (VALID_KINDS.has(trimmed)) return trimmed
  const idx = trimmed.indexOf(':')
  if (idx <= 0) return trimmed
  const kind = trimmed.slice(0, idx)
  const id = trimmed.slice(idx + 1).trim()
  return kind === 'mcp' ? `mcp:${id}` : `${kind}:${id.toLowerCase()}`
}

export async function handlePolicyCommand(args: string[], ctx: CliContext) {
  const { values, run } = ctx
  const [sub, ...rest] = args

  if (!sub || sub === 'show') {
    const policy = await run('get-sync-policy')
    return outputPolicy(ctx, policy, [])
  }

  if (sub === 'exclude') {
    const [targetId, ...entries] = rest
    if (!targetId) {
      throw new Error(
        '请指定目标平台，例如：agentweave policy exclude pi plugin:ponytail',
      )
    }
    const { current, knownTargets, knownResources } = await knownContext(ctx)
    const warnings: string[] = []
    const lowerTarget = targetId.trim().toLowerCase()
    if (!knownTargets.has(lowerTarget) && !values.clear && !values.remove) {
      warnings.push(
        `平台「${lowerTarget}」不在内置或已安装的外部适配器列表中，已按原样保存以便跨机/后续接入生效`,
      )
    }
    if (values.clear) {
      if (!current.targets[lowerTarget]?.exclude?.length) {
        warnings.push(`平台「${lowerTarget}」当前没有已配置的黑名单项`)
      }
      const policy = await run('update-sync-policy', {
        action: 'exclude-clear',
        targetId,
      })
      return outputPolicy(ctx, policy, warnings)
    }
    if (!entries.length) {
      throw new Error(
        '请指定要排除的资源类型或资源键（如 mcp、plugin:ponytail），或传 --clear 清空。',
      )
    }
    const existing = new Set(current.targets[lowerTarget]?.exclude ?? [])
    for (const rawEntry of entries) {
      const key = canonicalEntry(rawEntry)
      if (values.remove) {
        if (!existing.has(key)) {
          warnings.push(`平台「${lowerTarget}」的黑名单中未找到「${key}」`)
        }
      } else if (!VALID_KINDS.has(key) && !knownResources.has(key)) {
        warnings.push(`中央仓库当前不存在「${key}」，已预先写入排除规则`)
      }
    }
    const policy = await run('update-sync-policy', {
      action: values.remove ? 'exclude-remove' : 'exclude-add',
      targetId,
      entries,
    })
    return outputPolicy(ctx, policy, warnings)
  }

  if (sub === 'only') {
    const [resourceKey, ...targets] = rest
    if (!resourceKey) {
      throw new Error(
        '请指定资源键与允许的目标平台，例如：agentweave policy only plugin:codex-kit codex',
      )
    }
    const { current, knownTargets, knownResources } = await knownContext(ctx)
    const warnings: string[] = []
    const canonical = canonicalEntry(resourceKey)
    if (values.clear) {
      if (!current.resources[canonical]?.only?.length) {
        warnings.push(`资源「${canonical}」当前未设置平台限定规则`)
      }
      const policy = await run('update-sync-policy', {
        action: 'only-clear',
        resourceKey,
      })
      return outputPolicy(ctx, policy, warnings)
    }
    if (!targets.length) {
      throw new Error(
        '请指定至少一个允许分发的目标平台，或传 --clear 恢复默认全平台分发。',
      )
    }
    if (!knownResources.has(canonical)) {
      warnings.push(`中央仓库当前不存在「${canonical}」，已预先写入限定规则`)
    }
    for (const t of targets) {
      const lowerTarget = t.trim().toLowerCase()
      if (!knownTargets.has(lowerTarget)) {
        warnings.push(
          `平台「${lowerTarget}」不在内置或已安装的外部适配器列表中，已按原样保存`,
        )
      }
    }
    const policy = await run('update-sync-policy', {
      action: 'only-set',
      resourceKey,
      targets,
    })
    return outputPolicy(ctx, policy, warnings)
  }

  throw new Error(`未知的 policy 子命令：${sub}（可选：show、exclude、only）。`)
}
