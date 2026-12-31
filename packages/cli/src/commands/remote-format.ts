import { existsSync } from 'node:fs'
import { UserCancelledError, type CliContext } from '../cli-io.js'
import {
  MAX_POLL_INTERVAL_SEC,
  MIN_POLL_INTERVAL_SEC,
} from '../remote/autostart-templates.js'
import type {
  ConflictChoice,
  RemoteConfig,
  RemoteConflictItem,
  RemoteJoinPlan,
  RemotePullResult,
  RemotePushResult,
  RemoteResolveResult,
  RemoteStatusResult,
} from '../remote/types.js'

const SHORTHAND_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u

export async function promptRepoUrl(
  ctx: CliContext,
): Promise<{ url: string; shorthand?: string; protocol?: 'https' | 'ssh' }> {
  const input = (
    await ctx.question(
      '请输入远程 Git 仓库地址（支持 HTTPS、SSH 或 GitHub 简写 owner/repo）：',
    )
  ).trim()
  if (!input) throw new UserCancelledError('未输入仓库地址，已取消远程初始化。')
  if (!isGithubShorthand(input)) return { url: input }
  const protoAnswer = (
    await ctx.question(
      '选择连接协议：[1] HTTPS（默认，适合 gh / 凭据管理器）  [2] SSH（适合 SSH Key）：',
    )
  )
    .trim()
    .toLowerCase()
  const protocol: 'https' | 'ssh' =
    protoAnswer === '2' || protoAnswer === 'ssh' ? 'ssh' : 'https'
  return {
    url: expandGithubShorthand(input, protocol),
    shorthand: input,
    protocol,
  }
}

export function isGithubShorthand(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('-') || trimmed.startsWith('.'))
    return false
  if (!SHORTHAND_REPO_RE.test(trimmed)) return false
  if (existsSync(trimmed)) return false
  return true
}

export function expandGithubShorthand(
  shorthand: string,
  protocol: 'https' | 'ssh',
): string {
  const clean = shorthand.trim().replace(/\.git$/iu, '')
  return protocol === 'ssh'
    ? `git@github.com:${clean}.git`
    : `https://github.com/${clean}.git`
}

export function parseConflictChoice(raw?: string): ConflictChoice | undefined {
  if (!raw) return undefined
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'local' || normalized === 'remote') return normalized
  throw new Error(`无效的冲突策略：${raw}（仅支持 local 或 remote）。`)
}

export function parseResolveFlags(
  raw?: string[],
): Record<string, ConflictChoice> {
  const result: Record<string, ConflictChoice> = {}
  for (const item of raw ?? []) {
    const idx = item.lastIndexOf('=')
    if (idx <= 0 || idx === item.length - 1) {
      throw new Error(
        `无效的 --resolve 格式：${item}（应为 KIND:ID=local 或 KIND:ID=remote）。`,
      )
    }
    const key = item.slice(0, idx).trim()
    const side = parseConflictChoice(item.slice(idx + 1))!
    result[key] = side
  }
  return result
}

export function parseInterval(raw?: string): number | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!/^\d+$/u.test(trimmed)) {
    throw new Error(
      `轮询间隔 --interval 必须为 ${MIN_POLL_INTERVAL_SEC} ~ ${MAX_POLL_INTERVAL_SEC} 之间的整数（秒），收到：${raw}`,
    )
  }
  const parsed = Number.parseInt(trimmed, 10)
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_POLL_INTERVAL_SEC ||
    parsed > MAX_POLL_INTERVAL_SEC
  ) {
    throw new Error(
      `轮询间隔 --interval 必须为 ${MIN_POLL_INTERVAL_SEC} ~ ${MAX_POLL_INTERVAL_SEC} 之间的整数（秒），收到：${raw}`,
    )
  }
  return parsed
}

export function printRemoteConfig(config: RemoteConfig, ctx: CliContext) {
  ctx.print(`远程仓库  ${config.url}（分支：${config.branch}）`)
  ctx.print(
    `同步策略  自动推送:${config.autoPush ? '开' : '关'}  自动分发:${config.autoDistribute ? '开' : '关'}  同步删旧:${config.syncDeletes ? '开' : '关'}  轮询:${config.pollIntervalSec}s  桌面提醒:${config.notify ? '开' : '关'}${config.allowSecrets ? '  密钥放行:开' : ''}`,
  )
}

export async function promptConflictResolutions(
  conflicts: RemoteConflictItem[],
  initial: Record<string, ConflictChoice>,
  defaultChoice: ConflictChoice | undefined,
  ctx: CliContext,
  interactive: boolean,
): Promise<Record<string, ConflictChoice>> {
  const resolved = { ...initial }
  const unresolved = conflicts.filter(
    (item) => !resolved[item.key] && !defaultChoice,
  )
  if (!unresolved.length || !interactive || ctx.values.json) return resolved

  ctx.print(`发现 ${unresolved.length} 项内容冲突：`)
  if (unresolved.length > 2) {
    const batch = (
      await ctx.question(
        '  处理方式：[1] 逐项选择（默认）  [2] 全部保留本机  [3] 全部采用远端：',
      )
    )
      .trim()
      .toLowerCase()
    if (batch === '2' || batch === 'l' || batch === 'local') {
      for (const item of unresolved) resolved[item.key] = 'local'
      return resolved
    }
    if (batch === '3' || batch === 'r' || batch === 'remote') {
      for (const item of unresolved) resolved[item.key] = 'remote'
      return resolved
    }
    if (batch && batch !== '1') {
      throw new Error(`无法识别的选择：${batch}（请输入 1、2 或 3）。`)
    }
  }

  for (const item of unresolved) {
    ctx.print(
      `  冲突  ${item.key}（${item.name}）\n    本机：${item.localSummary}\n    远端：${item.remoteSummary}`,
    )
    const answer = (
      await ctx.question('  保留哪一份？[1] 本机  [2] 远端（默认 2）：')
    )
      .trim()
      .toLowerCase()
    if (answer === '1' || answer === 'l' || answer === 'local') {
      resolved[item.key] = 'local'
    } else if (
      !answer ||
      answer === '2' ||
      answer === 'r' ||
      answer === 'remote'
    ) {
      resolved[item.key] = 'remote'
    } else {
      throw new Error(`无法识别的选择：${answer}（请输入 1 或 2）。`)
    }
  }
  return resolved
}

function statusDot(kind: 'ok' | 'warn' | 'off'): string {
  if (process.env.TERM === 'dumb') {
    return kind === 'ok' ? '[OK]' : kind === 'warn' ? '[!]' : '[ ]'
  }
  return kind === 'ok' ? '●' : kind === 'warn' ? '▲' : '○'
}

export function printJoinPlan(plan: RemoteJoinPlan, ctx: CliContext) {
  const modeLabels: Record<RemoteJoinPlan['mode'], string> = {
    'bootstrap-push': '首次上传（远端为空，将推送本机中央仓库）',
    'fresh-pull': '新机拉取（本机 store/ 为空，将拉取远端并分发）',
    'join-merge': '双机合并（非冲突项自动并集，冲突项按选择保留）',
    'already-linked': '已绑定远程仓库',
  }
  ctx.print(`模式  ${modeLabels[plan.mode]}`)
  ctx.print(`远端  ${plan.url}（分支：${plan.branch}）`)
  ctx.print(
    `比对  远端独有 ${plan.remoteOnly.length} 项 · 本机独有 ${plan.localOnly.length} 项 · 内容一致 ${plan.same.length} 项 · 冲突 ${plan.conflicts.length} 项`,
  )
  for (const item of plan.remoteOnly) ctx.print(`  + 远端拉入  ${item.key}`)
  for (const item of plan.localOnly)
    ctx.print(`  ↑ 本机保留并推送  ${item.key}`)
  for (const conflict of plan.conflicts) {
    ctx.print(
      `  ${statusDot('warn')} 冲突  ${conflict.key}  本机：${conflict.localSummary}  |  远端：${conflict.remoteSummary}`,
    )
  }
  if (
    plan.mode === 'fresh-pull' &&
    plan.localExistingCount &&
    plan.localExistingCount > 0
  ) {
    const sample = (plan.localExistingKeys ?? []).slice(0, 4).join('、')
    ctx.print(
      `  ${statusDot('warn')} 注意  检测到本机 Agent 已有 ${plan.localExistingCount} 项非内置配置（如 ${sample}${plan.localExistingCount > 4 ? ' 等' : ''}），但中央 store/ 为空。继续拉取会用远端同名项覆盖本机且不会上传这些本地配置；如需与远端取并集，建议先运行 agentweave init 导入后再绑定。`,
    )
  }
  for (const finding of plan.secretWarnings) {
    ctx.print(
      `  ${statusDot('warn')} 密钥警告  ${finding.path} (${finding.location})  ${finding.reason} [${finding.preview}]`,
    )
  }
}

export function printPullSummary(result: RemotePullResult, ctx: CliContext) {
  if (result.status === 'conflict') {
    ctx.print(
      `${statusDot('warn')} ${result.message ?? '拉取发生冲突，请运行 agentweave remote resolve 处理。'}`,
    )
    for (const c of result.conflicts ?? []) {
      ctx.print(
        `  ! 冲突  ${c.key}  本机：${c.localSummary}  |  远端：${c.remoteSummary}`,
      )
    }
    return
  }
  if (result.status === 'error') {
    ctx.print(`${statusDot('warn')} ${result.message ?? '拉取远程更新失败。'}`)
    for (const f of result.secretWarnings ?? []) {
      ctx.print(
        `  ${statusDot('warn')} ${f.path} (${f.location})  ${f.reason} [${f.preview}]`,
      )
    }
    return
  }
  if (result.status === 'up-to-date') {
    ctx.print(
      `${statusDot('ok')} ${result.message ?? '远端无新提交，本地中央仓库已是最新。'}`,
    )
    return
  }
  ctx.print(
    `${statusDot('ok')} 已拉取最新提交 ${result.commit?.slice(0, 8) ?? ''}。`,
  )
  if (result.removedResources.length) {
    ctx.print(
      `  远端已删除 ${result.removedResources.length} 项资源（${result.removedResources.join('、')}），已清理本机副本 ${result.prunedCount ?? 0} 处。`,
    )
  }
  if (result.distributed && !result.distributed.skipped) {
    ctx.print(
      `  已自动分发至 ${result.distributed.appliedTargets.join('、') || '本机平台'}（${result.distributed.changes} 项变更）。`,
    )
  }
  for (const warning of result.distributed?.warnings ?? []) {
    ctx.print(`  ${statusDot('warn')} 提示  ${warning}`)
  }
  for (const f of result.secretWarnings ?? []) {
    ctx.print(
      `  ${statusDot('warn')} ${f.path} (${f.location})  ${f.reason} [${f.preview}]`,
    )
  }
}

export function printResolveSummary(
  result: RemoteResolveResult,
  ctx: CliContext,
) {
  const headline = (result.message ?? '冲突已解决').replace(/。$/u, '')
  const shortCommit = result.commit?.slice(0, 8) ?? '无'
  const pushLabel = result.pushed ? '，已推送' : '，无需推送'
  ctx.print(
    `${statusDot('ok')} ${headline}（提交 ${shortCommit}${pushLabel}）。`,
  )
  if (result.distributed && !result.distributed.skipped) {
    ctx.print(
      `  已分发至 ${result.distributed.appliedTargets.join('、') || '本机平台'}（${result.distributed.changes} 项变更）。`,
    )
  }
  for (const warning of result.distributed?.warnings ?? []) {
    ctx.print(`  ${statusDot('warn')} 提示  ${warning}`)
  }
}

export function printPushSummary(result: RemotePushResult, ctx: CliContext) {
  if (result.status === 'pushed') {
    ctx.print(
      `${statusDot('ok')} 已推送至远程仓库（提交 ${result.commit?.slice(0, 8) ?? ''}）。`,
    )
    for (const warning of result.crossOsWarnings ?? []) {
      ctx.print(`  ${statusDot('warn')} 提示  ${warning}`)
    }
    return
  }
  if (result.status === 'up-to-date') {
    ctx.print(`${statusDot('ok')} ${result.message ?? '当前无待推送变更。'}`)
    return
  }
  ctx.print(
    `${statusDot('warn')} ${result.message ?? `推送状态：${result.status}`}`,
  )
  for (const f of result.secretWarnings ?? []) {
    ctx.print(
      `  ${statusDot('warn')} ${f.path} (${f.location})  ${f.reason} [${f.preview}]`,
    )
  }
  for (const c of result.conflicts ?? []) {
    ctx.print(
      `  ! 冲突  ${c.key}  本机：${c.localSummary}  |  远端：${c.remoteSummary}`,
    )
  }
}

export function printStatus(status: RemoteStatusResult, ctx: CliContext) {
  if (!status.configured || !status.config) {
    ctx.print(
      `${statusDot('off')} 远程 Git 同步未启用（可选功能；运行 agentweave remote init 开启引导）。`,
    )
    return
  }
  const { config, runtime, git, daemon, autostart } = status
  const stateDot =
    runtime.state === 'idle'
      ? statusDot('ok')
      : runtime.state === 'syncing'
        ? statusDot('ok')
        : statusDot('warn')
  ctx.print(`远程仓库  ${config.url}（分支：${config.branch}）`)
  ctx.print(
    `同步状态  ${stateDot} ${runtime.state}  当前提交：${git.head?.slice(0, 8) ?? '无'}  未提交变更：${git.dirty ? '有' : '无'}`,
  )
  ctx.print(
    `同步策略  自动推送:${config.autoPush ? '开' : '关'}  自动分发:${config.autoDistribute ? '开' : '关'}  同步删旧:${config.syncDeletes ? '开' : '关'}  轮询:${config.pollIntervalSec}s  桌面提醒:${config.notify ? '开' : '关'}${config.allowSecrets ? '  密钥放行:开' : ''}`,
  )
  ctx.print(
    `后台守护  ${daemon.running ? `${statusDot('ok')} 运行中（PID ${daemon.pid}）` : `${statusDot('off')} 未运行`}  开机自启：${autostart.installed ? `${statusDot('ok')} 已开启` : `${statusDot('off')} 未开启（可选）`}`,
  )
  if (runtime.lastError)
    ctx.print(`最近异常  ${statusDot('warn')} ${runtime.lastError}`)
  for (const warning of runtime.lastWarnings ?? []) {
    ctx.print(`最近提示  ${statusDot('warn')} ${warning}`)
  }
  for (const c of runtime.conflicts ?? []) {
    ctx.print(
      `  ! 冲突  ${c.key}  本机：${c.localSummary}  |  远端：${c.remoteSummary}`,
    )
  }
}
