import type { CliContext } from '../cli-io.js'
import {
  disableAutostart,
  enableAutostart,
  getAutostartStatus,
} from '../remote/autostart.js'
import type { RemoteConfigPatch } from '../remote/types.js'
import { parseInterval, printRemoteConfig } from './remote-format.js'
import type { RemoteCommandEnv } from './remote.js'

export function parseToggle(
  onFlag: boolean | undefined,
  offFlag: boolean | undefined,
  onName: string,
  offName: string,
): boolean | undefined {
  if (onFlag && offFlag) {
    throw new Error(`参数冲突：不能同时传入 --${onName} 与 --${offName}。`)
  }
  if (onFlag) return true
  if (offFlag) return false
  return undefined
}

export function parseRemoteToggleOptions(values: CliContext['values']) {
  return {
    autoPush: parseToggle(
      values['auto-push'],
      values['no-auto-push'],
      'auto-push',
      'no-auto-push',
    ),
    autoDistribute: parseToggle(
      values['auto-sync'],
      values['no-sync'],
      'auto-sync',
      'no-sync',
    ),
    syncDeletes: parseToggle(
      values['sync-deletes'],
      values['no-sync-deletes'],
      'sync-deletes',
      'no-sync-deletes',
    ),
    notify: parseToggle(
      values.notify,
      values['no-notify'],
      'notify',
      'no-notify',
    ),
  }
}

export function assertRemoteArgs(
  sub: string,
  rest: string[],
  maxArgs: number,
  hint?: string,
) {
  if (rest.length <= maxArgs) return
  const extra = rest.slice(maxArgs).join(' ')
  const suffix = hint ? `（${hint}）` : ''
  throw new Error(`remote ${sub} 不接受多余的位置参数：${extra}${suffix}。`)
}

export async function handleRemoteConfigSubcommand(
  ctx: CliContext,
  env: RemoteCommandEnv,
) {
  const { values } = ctx
  const status = await env.remote.status()
  if (!status.configured || !status.config) {
    throw new Error(
      '当前未启用远程 Git 同步，请先运行 agentweave remote init <仓库地址> --apply。',
    )
  }

  const patch: RemoteConfigPatch = {}
  const interval = parseInterval(values.interval)
  if (interval !== undefined) patch.pollIntervalSec = interval

  const toggles = parseRemoteToggleOptions(values)
  if (toggles.autoPush !== undefined) patch.autoPush = toggles.autoPush
  if (toggles.autoDistribute !== undefined)
    patch.autoDistribute = toggles.autoDistribute
  if (toggles.syncDeletes !== undefined) patch.syncDeletes = toggles.syncDeletes
  if (toggles.notify !== undefined) patch.notify = toggles.notify
  const allowSecrets = parseToggle(
    values['allow-secrets'],
    values['no-allow-secrets'],
    'allow-secrets',
    'no-allow-secrets',
  )
  if (allowSecrets !== undefined) patch.allowSecrets = allowSecrets

  if (!Object.keys(patch).length) {
    return values.json
      ? ctx.print({ config: status.config, changed: false })
      : printRemoteConfig(status.config, ctx)
  }

  const result = await env.remote.updateConfig(patch)
  if (values.json) return ctx.print(result)
  ctx.print(result.message)
  printRemoteConfig(result.config, ctx)
  if (result.autostart?.message) ctx.print(result.autostart.message)
  for (const w of result.autostart?.warnings ?? []) ctx.print(`提示  ${w}`)
  if (
    patch.pollIntervalSec !== undefined &&
    patch.pollIntervalSec !== status.config.pollIntervalSec &&
    status.daemon.running &&
    !status.autostart.installed
  ) {
    ctx.print(
      '提示  当前有手动运行的后台守护进程（remote watch），请重启以使新的轮询间隔生效。',
    )
  }
}

export async function handleRemoteAutostartSubcommand(
  rest: string[],
  ctx: CliContext,
  env: RemoteCommandEnv,
) {
  const { values } = ctx
  const action = rest[0] ?? 'status'
  const status = await env.remote.status()
  const explicitInterval = parseInterval(values.interval)
  const intervalSec = explicitInterval ?? status.config?.pollIntervalSec ?? 60
  const common = {
    home: env.home,
    repositoryRoot: env.repositoryRoot,
    pollIntervalSec: intervalSec,
    dryRun: values['dry-run'] === true,
  }
  if (action === 'status') {
    const info = await getAutostartStatus(common)
    return ctx.print(
      values.json
        ? info
        : `开机自启（${info.method}）  ${info.installed ? '已开启' : '未开启'}${info.configPath ? `  ${info.configPath}` : info.taskName ? `  ${info.taskName}` : ''}`,
    )
  }
  if (action === 'enable') {
    if (!status.configured && !values['dry-run']) {
      throw new Error(
        '请先运行 agentweave remote init <仓库地址> --apply 绑定远程仓库后再开启开机自启。',
      )
    }
    if (
      explicitInterval !== undefined &&
      status.configured &&
      !values['dry-run'] &&
      status.config?.pollIntervalSec !== explicitInterval
    ) {
      await env.remote.updateConfig(
        { pollIntervalSec: explicitInterval },
        { refreshAutostart: false },
      )
    }
    const info = await enableAutostart(common)
    if (values.json) return ctx.print(info)
    ctx.print(info.message ?? '已开启开机自启。')
    for (const w of info.warnings ?? []) ctx.print(`提示  ${w}`)
    return
  }
  if (action === 'disable') {
    const info = await disableAutostart(common)
    return ctx.print(values.json ? info : (info.message ?? '已关闭开机自启。'))
  }
  throw new Error(
    `未知的 autostart 子命令：${action}（可选：enable、disable、status）。`,
  )
}
