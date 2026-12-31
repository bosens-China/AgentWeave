import { stdin, stdout } from 'node:process'
import { UserCancelledError, type CliContext } from '../cli-io.js'
import type { RemoteService } from '../remote/remote-service.js'
import { runSelfUpdate } from '../service/self-update.js'

export async function handleSelfUpdateCommand(
  ctx: CliContext,
  env: {
    repositoryRoot: string
    remote: RemoteService
    isTTY?: boolean
    stopProgress?: () => void
  },
) {
  try {
    await runSelfUpdateCommand(ctx, env)
  } catch (error) {
    if (error instanceof UserCancelledError) {
      env.stopProgress?.()
      ctx.print(ctx.values.json ? { cancelled: true } : '已取消升级。')
      return
    }
    throw error
  }
}

async function runSelfUpdateCommand(
  ctx: CliContext,
  env: {
    repositoryRoot: string
    remote: RemoteService
    isTTY?: boolean
    stopProgress?: () => void
  },
) {
  const { values } = ctx
  const interactive = env.isTTY ?? Boolean(stdin.isTTY && stdout.isTTY)
  const dryRun = values['dry-run'] === true

  const preview = await runSelfUpdate({
    repositoryRoot: env.repositoryRoot,
    remote: env.remote,
    apply: false,
  })
  env.stopProgress?.()

  if (
    preview.upToDate ||
    dryRun ||
    (!values.apply && (!interactive || values.json))
  ) {
    if (values.json) return ctx.print(preview)
    ctx.print(preview.message)
    if (preview.commandDisplay && !preview.upToDate) {
      ctx.print(`升级命令  ${preview.commandDisplay}`)
    }
    return
  }

  if (!preview.installMethod.supported) {
    throw new Error(
      preview.installMethod.hint ?? '当前安装方式不支持自动原地升级。',
    )
  }

  if (!values.yes) {
    if (!values.json) {
      ctx.print(
        `发现新版本  v${preview.currentVersion} → v${preview.latestVersion}`,
      )
      ctx.print(
        `安装方式  ${preview.installMethod.kind}（${preview.commandDisplay}）`,
      )
      if (preview.daemon?.wasRunning) {
        ctx.print(
          '提示  升级前将平滑停止后台同步守护进程，升级后自动按原配置拉起。',
        )
      }
    }
    const confirmed = await ctx.confirm(
      `确认立即升级 @agentweave/cli 到 v${preview.latestVersion}？`,
    )
    if (!confirmed) {
      ctx.print(values.json ? { cancelled: true } : '已取消升级。')
      return
    }
  }

  const result = await runSelfUpdate({
    repositoryRoot: env.repositoryRoot,
    remote: env.remote,
    apply: true,
  })
  if (values.json) return ctx.print(result)
  ctx.print(result.message)
  if (result.daemon?.restarted) {
    ctx.print('已使用新版 CLI 平滑重启后台同步守护进程。')
  } else if (result.daemon?.error) {
    ctx.print(`提示  ${result.daemon.error}；${result.daemon.hint ?? ''}`)
  } else if (result.daemon?.hint) {
    ctx.print(`提示  ${result.daemon.hint}`)
  }
  if (result.updated) {
    ctx.print(
      '提示  如需同步更新官方 Skills，可运行 agentweave github sync 或 npx @agentweave/install bosens-China/AgentWeave --all。',
    )
  }
}
