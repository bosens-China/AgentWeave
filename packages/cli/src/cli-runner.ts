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
import { handleRulesCommand } from './commands/rules.js'
import { handleOverviewCommand } from './commands/status.js'
import {
  handleDistributeCommand,
  handleProfileCommand,
  handleSyncCommand,
} from './commands/sync.js'
import {
  handleLocalCommands,
  handleResourceCommands,
} from './commands/resources.js'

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
    return handleOverviewCommand(command, args, ctx)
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
  if (command === 'build') return handleBuildCommand(args, ctx)
  if (command === 'update') return handleUpdateCommand(args, ctx)
  if (command === 'pack') return handlePackCommand(args, ctx)
  if (command === 'rules' || command === 'instructions')
    return handleRulesCommand(args, ctx)
  if (command === 'plugin') return handlePluginCommand(args, ctx)
  if (command === 'adapter') return handleAdapterCommand(args, ctx)
  if (command === 'profile') return handleProfileCommand(args, ctx)
  if (command === 'policy') return handlePolicyCommand(args, ctx)
  if (command === 'inspect') return handleInspectCommand(args, ctx)
  if (command === 'prune') return handlePruneCommand(args, ctx)
  if (command === 'sync') return handleSyncCommand(args, ctx)
  if (command === 'distribute') return handleDistributeCommand(ctx)
  if (await handleLocalCommands(command, args, ctx)) return
  if (await handleResourceCommands(command, args, ctx)) return

  throw new Error('未知命令，运行 agentweave --help 查看用法。')
}
