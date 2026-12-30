import type { OperationProgressReporter } from '@agentweave/protocol'
import { stdin, stdout } from 'node:process'
import { UserCancelledError, type CliContext } from '../cli-io.js'
import {
  disableAutostart,
  enableAutostart,
  getAutostartStatus,
} from '../remote/autostart.js'
import { runRemoteWatchDaemon } from '../remote/daemon.js'
import type { RemoteService } from '../remote/remote-service.js'
import type { RemoteSyncResult } from '../remote/types.js'
import {
  expandGithubShorthand,
  isGithubShorthand,
  parseConflictChoice,
  parseInterval,
  parseResolveFlags,
  printJoinPlan,
  printPullSummary,
  printPushSummary,
  printStatus,
  promptConflictResolutions,
  promptRepoUrl,
} from './remote-format.js'

export type RemoteCommandEnv = {
  home?: string
  repositoryRoot: string
  remote: RemoteService
  isTTY?: boolean
  onProgress?: OperationProgressReporter
  stopProgress?: () => void
}

async function withProgress<T>(
  env: RemoteCommandEnv,
  message: string,
  fn: () => Promise<T>,
): Promise<T> {
  env.onProgress?.({ phase: 'acquire', status: 'start', message })
  try {
    return await fn()
  } finally {
    env.stopProgress?.()
  }
}

export async function handleRemoteCommand(
  args: string[],
  ctx: CliContext,
  env: RemoteCommandEnv,
) {
  try {
    await runRemoteCommand(args, ctx, env)
  } catch (error) {
    if (error instanceof UserCancelledError) {
      env.stopProgress?.()
      ctx.print(ctx.values.json ? { cancelled: true } : error.message)
      return
    }
    throw error
  }
}

async function runRemoteCommand(
  args: string[],
  ctx: CliContext,
  env: RemoteCommandEnv,
) {
  const [sub, ...rest] = args
  const { values } = ctx
  const interactive = env.isTTY ?? Boolean(stdin.isTTY && stdout.isTTY)

  if (!sub || sub === 'status') {
    const status = await env.remote.status()
    return values.json ? ctx.print(status) : printStatus(status, ctx)
  }

  if (sub === 'init') {
    let url = rest[0]
    let wizardMode = false
    let shorthandInfo: { shorthand: string; protocol: 'https' | 'ssh' } | undefined

    if (!url) {
      if (!interactive || values.json) {
        throw new Error(
          '请提供远程 Git 仓库地址，例如：agentweave remote init git@github.com:you/my-agentweave.git',
        )
      }
      wizardMode = true
      const picked = await promptRepoUrl(ctx)
      url = picked.url
      if (picked.shorthand && picked.protocol) {
        shorthandInfo = { shorthand: picked.shorthand, protocol: picked.protocol }
      }
    } else if (isGithubShorthand(url)) {
      const protocol: 'https' | 'ssh' = 'https'
      shorthandInfo = { shorthand: url, protocol }
      url = expandGithubShorthand(url, protocol)
    }

    const conflict = parseConflictChoice(values.conflict)
    let resolutions = parseResolveFlags(values.resolve)
    const intervalSec = parseInterval(values.interval)
    const buildOpts = (targetUrl: string) => ({
      url: targetUrl,
      branch: values.branch,
      conflict,
      resolutions,
      autoPush: values['no-auto-push'] ? false : undefined,
      autoDistribute: values['no-sync'] ? false : undefined,
      syncDeletes: values['no-sync-deletes'] ? false : undefined,
      notify: values['no-notify'] ? false : undefined,
      pollIntervalSec: intervalSec,
      allowSecrets: values['allow-secrets'] === true,
      autostart: values.autostart === true,
    })

    const fetchPreview = async () => {
      try {
        return await withProgress(env, '正在连接远程仓库并比对配置', () =>
          env.remote.init({ ...buildOpts(url), apply: false }),
        )
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        if (
          wizardMode &&
          shorthandInfo &&
          /Authentication failed|Permission denied|could not read Username|Repository not found/iu.test(
            msg,
          )
        ) {
          const altProtocol: 'https' | 'ssh' =
            shorthandInfo.protocol === 'https' ? 'ssh' : 'https'
          const retry = await ctx.confirm(
            `${shorthandInfo.protocol.toUpperCase()} 连接鉴权失败，是否改用 ${altProtocol.toUpperCase()} 重试？`,
          )
          if (retry) {
            shorthandInfo = { ...shorthandInfo, protocol: altProtocol }
            url = expandGithubShorthand(shorthandInfo.shorthand, altProtocol)
            return withProgress(env, `正在改用 ${altProtocol.toUpperCase()} 连接远程仓库`, () =>
              env.remote.init({ ...buildOpts(url), apply: false }),
            )
          }
        }
        throw error
      }
    }

    // Explicit URL without --apply stays strictly read-only preview.
    if (!values.apply && !wizardMode) {
      const plan = await fetchPreview()
      if (values.json) return ctx.print(plan)
      printJoinPlan(plan, ctx)
      ctx.print(
        plan.conflicts.length
          ? '\n预览模式未改动本地文件。确认后请追加 --apply（可用 --conflict local|remote 或 --resolve KIND:ID=local|remote 指定冲突处理）。'
          : '\n预览模式未改动本地文件。确认后请追加 --apply --yes 执行接入。',
      )
      return
    }

    const needsInteractivePreview = wizardMode || (!values.yes && interactive)
    if (needsInteractivePreview) {
      const preview = await fetchPreview()
      if (!values.json) printJoinPlan(preview, ctx)
      if (preview.conflicts.length) {
        resolutions = await promptConflictResolutions(
          preview.conflicts,
          resolutions,
          conflict,
          ctx,
          interactive,
        )
      }
    }
    if (!values.yes) {
      const ok = await ctx.confirm('确认绑定并执行上述同步操作？')
      if (!ok) {
        ctx.print(values.json ? { cancelled: true } : '已取消远程初始化。')
        return
      }
    }

    const result = await withProgress(env, '正在同步远程仓库并写入配置', () =>
      env.remote.init({ ...buildOpts(url), resolutions, apply: true }),
    )
    if (values.json) return ctx.print(result)
    if (!needsInteractivePreview) printJoinPlan(result, ctx)
    ctx.print(
      `已完成远程同步绑定（提交 ${result.commit?.slice(0, 8) ?? '无'}${result.pushed ? '，已推送' : ''}）。`,
    )
    if (result.distributed && !result.distributed.skipped) {
      ctx.print(
        `已分发至 ${result.distributed.appliedTargets.join('、') || '本机平台'}（${result.distributed.changes} 项变更）。`,
      )
    }
    if (result.autostart?.message) {
      ctx.print(result.autostart.message)
    } else if (interactive && !values.autostart) {
      const autoStatus = await getAutostartStatus({
        home: env.home,
        repositoryRoot: env.repositoryRoot,
      })
      if (autoStatus.supported && !autoStatus.installed) {
        const ans = (
          await ctx.question('是否顺便开启开机自动同步与冲突桌面提醒？[Y/n] ')
        )
          .trim()
          .toLowerCase()
        if (!ans || ans === 'y' || ans === 'yes') {
          const enabled = await enableAutostart({
            home: env.home,
            repositoryRoot: env.repositoryRoot,
            pollIntervalSec: intervalSec ?? 60,
          })
          ctx.print(enabled.message ?? '已开启开机自启。')
        } else {
          ctx.print('已跳过开机自启（后续可随时运行 agentweave remote autostart enable 开启）。')
        }
      }
    }
    return
  }

  if (sub === 'push') {
    const result = await withProgress(env, '正在推送中央仓库变更', () =>
      env.remote.push({ allowSecrets: values['allow-secrets'] === true }),
    )
    if (result.status === 'conflict' || result.status === 'blocked-secrets') {
      process.exitCode = 1
    }
    return values.json ? ctx.print(result) : printPushSummary(result, ctx)
  }

  if (sub === 'pull') {
    const result = await withProgress(env, '正在拉取远程仓库更新', () =>
      env.remote.pull({
        autoDistribute: values['no-sync'] ? false : undefined,
        syncDeletes: values['no-sync-deletes'] ? false : undefined,
      }),
    )
    if (result.status === 'conflict' || result.status === 'error') {
      process.exitCode = 1
    }
    return values.json ? ctx.print(result) : printPullSummary(result, ctx)
  }

  if (sub === 'sync') {
    const result: RemoteSyncResult = await withProgress(env, '正在与远程仓库双向同步', () =>
      env.remote.sync({
        autoDistribute: values['no-sync'] ? false : undefined,
        syncDeletes: values['no-sync-deletes'] ? false : undefined,
        allowSecrets: values['allow-secrets'] === true,
      }),
    )
    if (
      result.status === 'conflict' ||
      result.status === 'blocked-secrets' ||
      result.status === 'error'
    ) {
      process.exitCode = 1
    }
    if (values.json) return ctx.print(result)
    printPullSummary(result.pulled, ctx)
    if (result.pushed) printPushSummary(result.pushed, ctx)
    return
  }

  if (sub === 'resolve') {
    const conflict = parseConflictChoice(values.conflict)
    let resolutions = parseResolveFlags(values.resolve)
    const preview = await withProgress(env, '正在检查远程同步冲突', () =>
      env.remote.resolve({ apply: false }),
    )
    if (!values.apply) {
      if (values.json) return ctx.print(preview)
      ctx.print(preview.message ?? '')
      for (const c of preview.conflicts) {
        ctx.print(`  ! 冲突  ${c.key}  本机：${c.localSummary}  |  远端：${c.remoteSummary}`)
      }
      return
    }
    if (preview.conflicts.length) {
      resolutions = await promptConflictResolutions(
        preview.conflicts,
        resolutions,
        conflict,
        ctx,
        interactive,
      )
    }
    if (!values.yes) {
      const ok = await ctx.confirm('确认按所选版本合并冲突并推送至远程仓库？')
      if (!ok) {
        ctx.print(values.json ? { cancelled: true } : '已取消冲突解决。')
        return
      }
    }
    const result = await withProgress(env, '正在合并冲突并推送', () =>
      env.remote.resolve({
        apply: true,
        conflict,
        resolutions,
        autoDistribute: values['no-sync'] ? false : undefined,
        allowSecrets: values['allow-secrets'] === true,
      }),
    )
    if (values.json) return ctx.print(result)
    ctx.print(result.message ?? '冲突已解决。')
    return
  }

  if (sub === 'watch') {
    const result = await runRemoteWatchDaemon({
      repositoryRoot: env.repositoryRoot,
      remote: env.remote,
      intervalSec: parseInterval(values.interval),
      once: values.once === true,
      watchFs: values['no-watch-fs'] ? false : true,
      onLog: values.json ? undefined : (line) => ctx.print(line),
    })
    if (values.json) ctx.print(result)
    return
  }

  if (sub === 'autostart') {
    const action = rest[0] ?? 'status'
    const status = await env.remote.status()
    const intervalSec =
      parseInterval(values.interval) ?? status.config?.pollIntervalSec ?? 60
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
      const info = await enableAutostart(common)
      return ctx.print(values.json ? info : (info.message ?? '已开启开机自启。'))
    }
    if (action === 'disable') {
      const info = await disableAutostart(common)
      return ctx.print(values.json ? info : (info.message ?? '已关闭开机自启。'))
    }
    throw new Error(`未知的 autostart 子命令：${action}（可选：enable、disable、status）。`)
  }

  if (sub === 'disconnect') {
    if (!values.yes) {
      const ok = await ctx.confirm(
        '确认解除远程 Git 同步绑定并关闭开机自启？（不会删除本地 store/ 文件）',
      )
      if (!ok) {
        ctx.print(values.json ? { cancelled: true } : '已取消解除绑定。')
        return
      }
    }
    const result = await env.remote.disconnect()
    return ctx.print(values.json ? result : result.message)
  }

  throw new Error(
    `未知的 remote 子命令：${sub}（可选：init、status、push、pull、sync、resolve、watch、autostart、disconnect）。`,
  )
}
