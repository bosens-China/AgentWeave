import { spawn } from 'node:child_process'
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { optional } from '../adapters/files.js'
import {
  buildAutostartPath,
  buildLinuxSystemdUnit,
  buildMacosLaunchdPlist,
  buildWatchArgs,
  buildWindowsVbsLauncher,
  detectVolatileNodeHint,
  LINUX_SERVICE_NAME,
  MACOS_LABEL,
  WINDOWS_TASK_NAME,
} from './autostart-templates.js'
import { stopDaemonGracefully } from './remote-status.js'
import type { AutostartStatus } from './types.js'

export {
  buildAutostartPath,
  buildLinuxSystemdUnit,
  buildMacosLaunchdPlist,
  buildWatchArgs,
  buildWindowsVbsLauncher,
  detectVolatileNodeHint,
} from './autostart-templates.js'

export type AutostartOptions = {
  home?: string
  repositoryRoot: string
  pollIntervalSec?: number
  nodePath?: string
  cliPath?: string
  platform?: NodeJS.Platform
  envPath?: string
  agentweaveHome?: string
  dryRun?: boolean
}

function execTool(
  command: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      resolvePromise({ code: 1, stdout, stderr: '命令执行超时' })
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolvePromise({ code: 1, stdout, stderr: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({
        code: code ?? 1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      })
    })
  })
}

function resolvePaths(options: AutostartOptions) {
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  const nodePath = options.nodePath ?? process.execPath
  const cliPath = resolve(options.cliPath ?? process.argv[1] ?? '')
  const watchArgs = buildWatchArgs(
    options.repositoryRoot,
    options.pollIntervalSec ?? 60,
  )
  const warnings: string[] = []
  const envPath =
    platform === 'darwin' || platform === 'linux'
      ? buildAutostartPath({
          currentPath: options.envPath ?? process.env.PATH,
          home,
          platform,
          onWarning: (warning) => warnings.push(warning),
        })
      : undefined
  const agentweaveHome = options.agentweaveHome ?? process.env.AGENTWEAVE_HOME
  const volatileNodeHint = detectVolatileNodeHint(nodePath)
  if (volatileNodeHint) warnings.push(volatileNodeHint)
  const logPath = join(options.repositoryRoot, 'remote.log')
  const macosPlist = join(
    home,
    'Library',
    'LaunchAgents',
    `${MACOS_LABEL}.plist`,
  )
  const linuxUnit = join(home, '.config', 'systemd', 'user', LINUX_SERVICE_NAME)
  const winLauncher = join(home, '.agentweave', 'remote-daemon.vbs')
  return {
    home,
    platform,
    nodePath,
    cliPath,
    watchArgs,
    envPath,
    agentweaveHome,
    warnings: warnings.length > 0 ? warnings : undefined,
    logPath,
    macosPlist,
    linuxUnit,
    winLauncher,
  }
}

export async function getAutostartStatus(
  options: AutostartOptions,
): Promise<AutostartStatus> {
  const paths = resolvePaths(options)
  if (paths.platform === 'darwin') {
    const installed = Boolean(await optional(lstat, paths.macosPlist))
    return {
      platform: paths.platform,
      supported: true,
      installed,
      method: 'macos-launchd',
      configPath: paths.macosPlist,
    }
  }
  if (paths.platform === 'win32') {
    const hasLauncher = Boolean(await optional(lstat, paths.winLauncher))
    const query =
      !hasLauncher ||
      options.dryRun ||
      process.env.AGENTWEAVE_SKIP_OS_AUTOSTART === '1'
        ? { code: hasLauncher ? 0 : 1 }
        : await execTool('schtasks', ['/Query', '/TN', WINDOWS_TASK_NAME])
    return {
      platform: paths.platform,
      supported: true,
      installed: query.code === 0,
      method: 'windows-task',
      taskName: WINDOWS_TASK_NAME,
      launcherPath: paths.winLauncher,
    }
  }
  if (paths.platform === 'linux') {
    const installed = Boolean(await optional(lstat, paths.linuxUnit))
    return {
      platform: paths.platform,
      supported: true,
      installed,
      method: 'linux-systemd',
      configPath: paths.linuxUnit,
    }
  }
  return {
    platform: paths.platform,
    supported: false,
    installed: false,
    method: 'unsupported',
    message: `当前系统（${paths.platform}）暂不支持自动注册开机自启，可手动运行 agentweave remote watch。`,
  }
}

export async function enableAutostart(
  options: AutostartOptions,
): Promise<AutostartStatus> {
  const paths = resolvePaths(options)
  const skipOs = process.env.AGENTWEAVE_SKIP_OS_AUTOSTART === '1'
  const command = [paths.nodePath, paths.cliPath, ...paths.watchArgs].join(' ')

  if (paths.platform === 'darwin') {
    const content = buildMacosLaunchdPlist(paths)
    const base: AutostartStatus = {
      platform: paths.platform,
      supported: true,
      installed: false,
      method: 'macos-launchd',
      configPath: paths.macosPlist,
      command,
      envPath: paths.envPath,
      ...(paths.warnings ? { warnings: paths.warnings } : {}),
    }
    if (options.dryRun) return { ...base, dryRun: true }
    await mkdir(join(paths.home, 'Library', 'LaunchAgents'), {
      recursive: true,
    })
    await writeFile(paths.macosPlist, content, 'utf8')
    if (!skipOs) {
      const stopResult = await stopDaemonGracefully(options.repositoryRoot)
      if (stopResult.wasRunning && !stopResult.stopped) {
        return {
          ...base,
          installed: true,
          active: false,
          message:
            '已写入 LaunchAgent，但旧的后台同步守护进程未能在超时内退出；请手动结束旧进程后重新运行 agentweave remote autostart enable。',
        }
      }
      await execTool('launchctl', ['unload', '-w', paths.macosPlist])
      const loaded = await execTool('launchctl', [
        'load',
        '-w',
        paths.macosPlist,
      ])
      if (loaded.code !== 0) {
        return {
          ...base,
          installed: true,
          active: false,
          message: `已写入 LaunchAgent，但 launchctl load 返回提示：${loaded.stderr || '请重新登录生效'}`,
        }
      }
    }
    return {
      ...base,
      installed: true,
      active: !skipOs,
      message: '已启用 macOS 开机自启与后台同步守护进程。',
    }
  }

  if (paths.platform === 'win32') {
    const vbs = buildWindowsVbsLauncher(paths)
    const base: AutostartStatus = {
      platform: paths.platform,
      supported: true,
      installed: false,
      method: 'windows-task',
      taskName: WINDOWS_TASK_NAME,
      launcherPath: paths.winLauncher,
      command,
      ...(paths.warnings ? { warnings: paths.warnings } : {}),
    }
    if (options.dryRun) return { ...base, dryRun: true }
    await mkdir(join(paths.home, '.agentweave'), { recursive: true })
    await writeFile(paths.winLauncher, Buffer.from(`\uFEFF${vbs}`, 'utf16le'))
    if (!skipOs) {
      const stopResult = await stopDaemonGracefully(options.repositoryRoot)
      const tr = `wscript.exe "${paths.winLauncher}"`
      const created = await execTool('schtasks', [
        '/Create',
        '/F',
        '/SC',
        'ONLOGON',
        '/DELAY',
        '0000:15',
        '/TN',
        WINDOWS_TASK_NAME,
        '/TR',
        tr,
      ])
      if (created.code !== 0) {
        throw new Error(
          `注册 Windows 计划任务失败：${created.stderr || created.stdout || '权限不足或系统不支持'}`,
        )
      }
      if (stopResult.wasRunning && !stopResult.stopped) {
        return {
          ...base,
          installed: true,
          active: false,
          message:
            '已更新 Windows 计划任务，但旧的后台同步守护进程未能在超时内退出；请手动结束旧进程后重新运行 agentweave remote autostart enable。',
        }
      }
      await execTool('schtasks', ['/Run', '/TN', WINDOWS_TASK_NAME])
    }
    return {
      ...base,
      installed: true,
      active: !skipOs,
      message: '已启用 Windows 计划任务开机无窗自启与后台同步守护进程。',
    }
  }

  if (paths.platform === 'linux') {
    const unit = buildLinuxSystemdUnit(paths)
    const base: AutostartStatus = {
      platform: paths.platform,
      supported: true,
      installed: false,
      method: 'linux-systemd',
      configPath: paths.linuxUnit,
      command,
      envPath: paths.envPath,
      ...(paths.warnings ? { warnings: paths.warnings } : {}),
    }
    if (options.dryRun) return { ...base, dryRun: true }
    await mkdir(join(paths.home, '.config', 'systemd', 'user'), {
      recursive: true,
    })
    await writeFile(paths.linuxUnit, unit, 'utf8')
    if (!skipOs) {
      const stopResult = await stopDaemonGracefully(options.repositoryRoot)
      if (stopResult.wasRunning && !stopResult.stopped) {
        return {
          ...base,
          installed: true,
          active: false,
          message:
            '已写入 systemd 用户单元，但旧的后台同步守护进程未能在超时内退出；请手动结束旧进程后重新运行 agentweave remote autostart enable。',
        }
      }
      await execTool('systemctl', ['--user', 'daemon-reload'])
      const enabled = await execTool('systemctl', [
        '--user',
        'enable',
        LINUX_SERVICE_NAME,
      ])
      const restarted =
        enabled.code === 0
          ? await execTool('systemctl', [
              '--user',
              'restart',
              LINUX_SERVICE_NAME,
            ])
          : enabled
      if (restarted.code !== 0) {
        return {
          ...base,
          installed: true,
          active: false,
          message: `已写入 systemd 用户单元，但 systemctl --user 启动失败：${restarted.stderr || '请检查用户会话'}`,
        }
      }
    }
    return {
      ...base,
      installed: true,
      active: !skipOs,
      message: '已启用 Linux systemd 用户开机自启与后台同步守护进程。',
    }
  }

  return getAutostartStatus(options)
}

export async function disableAutostart(
  options: AutostartOptions,
): Promise<AutostartStatus> {
  const paths = resolvePaths(options)
  const skipOs = process.env.AGENTWEAVE_SKIP_OS_AUTOSTART === '1'

  if (paths.platform === 'darwin') {
    if (!options.dryRun) {
      if (!skipOs)
        await execTool('launchctl', ['unload', '-w', paths.macosPlist])
      await rm(paths.macosPlist, { force: true })
    }
    return {
      platform: paths.platform,
      supported: true,
      installed: false,
      active: false,
      method: 'macos-launchd',
      configPath: paths.macosPlist,
      dryRun: options.dryRun,
      message: options.dryRun
        ? '将移除 macOS LaunchAgent 自启项。'
        : '已关闭 macOS 开机自启。',
    }
  }

  if (paths.platform === 'win32') {
    if (!options.dryRun) {
      await stopDaemonGracefully(options.repositoryRoot)
      if (!skipOs) {
        await execTool('schtasks', ['/End', '/TN', WINDOWS_TASK_NAME])
        await execTool('schtasks', ['/Delete', '/F', '/TN', WINDOWS_TASK_NAME])
      }
      await rm(paths.winLauncher, { force: true })
    }
    return {
      platform: paths.platform,
      supported: true,
      installed: false,
      active: false,
      method: 'windows-task',
      taskName: WINDOWS_TASK_NAME,
      launcherPath: paths.winLauncher,
      dryRun: options.dryRun,
      message: options.dryRun
        ? '将删除 Windows 计划任务与无窗启动脚本。'
        : '已关闭 Windows 开机自启。',
    }
  }

  if (paths.platform === 'linux') {
    if (!options.dryRun) {
      if (!skipOs) {
        await execTool('systemctl', [
          '--user',
          'disable',
          '--now',
          LINUX_SERVICE_NAME,
        ])
        await execTool('systemctl', ['--user', 'daemon-reload'])
      }
      await rm(paths.linuxUnit, { force: true })
    }
    return {
      platform: paths.platform,
      supported: true,
      installed: false,
      active: false,
      method: 'linux-systemd',
      configPath: paths.linuxUnit,
      dryRun: options.dryRun,
      message: options.dryRun
        ? '将移除 Linux systemd 用户自启单元。'
        : '已关闭 Linux 开机自启。',
    }
  }

  return getAutostartStatus(options)
}
