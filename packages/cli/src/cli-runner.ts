import { createService } from './service/index.js'
import { createCliContext, help, parseCliArgs, type CliRun } from './cli-io.js'
import { createCliProgressRenderer } from './cli-progress.js'
import { handleAdapterCommand } from './commands/adapters.js'
import {
  handleBuildCommand,
  handlePackCommand,
  handleUpdateCommand,
} from './commands/build.js'
import { handlePluginCommand } from './commands/cleanup.js'
import { handleInspectCommand } from './commands/inspect.js'
import { handlePolicyCommand } from './commands/policy.js'
import { handlePruneCommand } from './commands/prune.js'
import { handleRemoteCommand } from './commands/remote.js'
import { handleRulesCommand } from './commands/rules.js'
import { handleSelfUpdateCommand } from './commands/self-update.js'
import { handleOverviewCommand } from './commands/status.js'
import { handleSyncCommand } from './commands/sync.js'
import { handleResourceCommands } from './commands/resources.js'

export type RunCliOptions = {
  args?: string[]
  home?: string
  write?: (line: string) => void
  writeStderr?: (chunk: string) => void
  isTTY?: boolean
}

export async function runCli(options: RunCliOptions = {}) {
  const { values, positionals } = parseCliArgs(options.args)
  const [command, ...args] = positionals
  const service = createService({ home: options.home, root: values.root })
  const write = options.write ?? ((line: string) => console.log(line))
  const progress = createCliProgressRenderer({
    json: values.json === true,
    isTTY: options.isTTY,
    writeStderr: options.writeStderr,
  })
  const run: CliRun = async (action, body) => {
    try {
      return await service.run(
        action,
        body as Record<string, unknown> | undefined,
        progress.reporter ? { onProgress: progress.reporter } : undefined,
      )
    } finally {
      progress.stop()
    }
  }
  const ctx = createCliContext(values, run, {
    write,
    isTTY: options.isTTY,
  })

  if (values.help || command === 'help') return ctx.print(help)
  if (values.version) return ctx.print((await run('capabilities')).version)
  if (command === 'capabilities')
    return write(JSON.stringify(await run('capabilities'), null, 2))

  if (
    command === 'init' ||
    !command ||
    command === 'status' ||
    command === 'list' ||
    command === 'show' ||
    command === 'targets'
  ) {
    return handleOverviewCommand(command, args, ctx, service.remote)
  }

  if (command === 'check-update') {
    const info = await run('check-update')
    ctx.print(
      values.json
        ? info
        : (info.error ??
            (info.hasUpdate
              ? '可更新到 ' + info.latestVersion + '  ' + info.releaseUrl
              : '已是最新版本 ' + info.currentVersion)),
    )
    if (info.error) process.exitCode = 1
    return
  }
  if (command === 'self-update') {
    return handleSelfUpdateCommand(ctx, {
      repositoryRoot: service.repositoryRoot,
      remote: service.remote,
      isTTY: options.isTTY,
      stopProgress: progress.stop,
    })
  }
  if (command === 'build') return handleBuildCommand(args, ctx)
  if (command === 'update') return handleUpdateCommand(args, ctx)
  if (command === 'pack') return handlePackCommand(args, ctx)
  if (command === 'rules' || command === 'instructions')
    return handleRulesCommand(args, ctx)
  if (command === 'plugin') return handlePluginCommand(args, ctx)
  if (command === 'adapter') return handleAdapterCommand(args, ctx)
  if (command === 'policy') return handlePolicyCommand(args, ctx)
  if (command === 'remote') {
    return handleRemoteCommand(args, ctx, {
      home: options.home,
      repositoryRoot: service.repositoryRoot,
      remote: service.remote,
      isTTY: options.isTTY,
      onProgress: progress.reporter,
      stopProgress: progress.stop,
    })
  }
  if (command === 'inspect') return handleInspectCommand(args, ctx)
  if (command === 'prune') return handlePruneCommand(args, ctx)
  if (command === 'sync') return handleSyncCommand(args, ctx)
  if (await handleResourceCommands(command, args, ctx)) return

  const hint = command ? REMOVED_COMMAND_HINTS[command] : undefined
  const error = new Error(
    '未知命令，运行 agentweave --help 查看用法。',
  ) as Error & {
    hint?: string
  }
  if (hint) error.hint = hint
  throw error
}

const REMOVED_COMMAND_HINTS: Record<string, string> = {
  scan: 'scan 已移除；请改用 agentweave inspect（只读盘点本机各平台资源）',
  profile:
    'profile 已移除；请改用 agentweave policy（管理 store/sync-policy.json 差异分发策略）',
  source:
    'source 已移除；请改用 agentweave inspect --json 获取 physicalPath 后直接编辑',
  create:
    'create 已移除；请直接按规范维护 ~/AgentWeave/store/，或使用 agentweave rules set / import',
  save: 'save 已移除；请直接按规范维护 ~/AgentWeave/store/，或使用 agentweave rules set / import',
  distribute:
    'distribute 已移除；请改用 agentweave build + sync，或无状态直装 npx @agentweave/install',
}
