import { spawn } from 'node:child_process'
import type { RemoteService } from '../remote/remote-service.js'
import { stopDaemonGracefully } from '../remote/remote-status.js'
import {
  buildUpgradeInvocation,
  CLI_PACKAGE_NAME,
  detectInstallMethod,
  resolveSiblingNpmCli,
  SEMVER_RE,
  type DetectedInstallMethod,
  type InstallMethodKind,
} from './self-update-detect.js'
import { checkUpdate, compareSemver, readPackageVersion } from './update.js'

export {
  buildUpgradeInvocation,
  detectInstallMethod,
  type DetectedInstallMethod,
  type InstallMethodKind,
} from './self-update-detect.js'

export type SelfUpdateResult = {
  applied: boolean
  updated: boolean
  upToDate: boolean
  currentVersion: string
  latestVersion?: string
  verifiedVersion?: string
  installMethod: DetectedInstallMethod
  commandDisplay?: string
  daemon?: {
    wasRunning: boolean
    autostartInstalled: boolean
    restarted: boolean
    error?: string
    hint?: string
  }
  message: string
}

function execSilent(
  command: string,
  args: string[],
  timeoutMs = 120_000,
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

async function queryLatestVersion(
  method: InstallMethodKind,
): Promise<{ latestVersion?: string; error?: string }> {
  if (method === 'npm' || method === 'pnpm') {
    const nodePath = process.execPath
    const npmCli = resolveSiblingNpmCli(nodePath)
    const inv =
      method === 'npm' && npmCli
        ? { cmd: nodePath, args: [npmCli, 'view', CLI_PACKAGE_NAME, 'version'] }
        : process.platform === 'win32'
          ? {
              cmd: 'cmd.exe',
              args: ['/d', '/s', '/c', `${method}.cmd`, 'view', CLI_PACKAGE_NAME, 'version'],
            }
          : { cmd: method, args: ['view', CLI_PACKAGE_NAME, 'version'] }
    const res = await execSilent(inv.cmd, inv.args, 15_000)
    const candidate = res.stdout.split(/\r?\n/u).at(-1)?.trim()
    if (res.code === 0 && candidate && SEMVER_RE.test(candidate)) {
      return { latestVersion: candidate }
    }
  }
  const fallback = await checkUpdate()
  return { latestVersion: fallback.latestVersion, error: fallback.error }
}

async function checkYarnV1(): Promise<boolean> {
  const res =
    process.platform === 'win32'
      ? await execSilent('cmd.exe', ['/d', '/s', '/c', 'yarn.cmd', '--version'], 10_000)
      : await execSilent('yarn', ['--version'], 10_000)
  return res.code === 0 && res.stdout.startsWith('1.')
}

function invokeInstalledAgentweave(args: string[], timeoutMs = 20_000) {
  return process.platform === 'win32'
    ? execSilent('cmd.exe', ['/d', '/s', '/c', 'agentweave.cmd', ...args], timeoutMs)
    : execSilent('agentweave', args, timeoutMs)
}

export async function runSelfUpdate(params: {
  repositoryRoot: string
  remote: RemoteService
  apply: boolean
}): Promise<SelfUpdateResult> {
  const currentVersion = await readPackageVersion()
  let installMethod = detectInstallMethod()
  if (installMethod.kind === 'yarn' && !(await checkYarnV1())) {
    installMethod = {
      kind: 'yarn-berry',
      supported: false,
      entryPath: installMethod.entryPath,
      hint: 'Yarn v2+ 已移除 yarn global，请改用 npm / pnpm / bun 全局安装并升级 @agentweave/cli。',
    }
  }

  const [{ latestVersion, error }, remoteStatus] = await Promise.all([
    queryLatestVersion(installMethod.kind),
    params.remote.status().catch(() => undefined),
  ])

  if (!latestVersion) {
    throw new Error(error ?? '无法查询 @agentweave/cli 最新版本，请检查网络或镜像源配置。')
  }

  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0
  const invocation = installMethod.supported
    ? buildUpgradeInvocation(installMethod.kind, latestVersion)
    : undefined

  const daemonBase = {
    wasRunning: Boolean(remoteStatus?.daemon.running),
    autostartInstalled: Boolean(remoteStatus?.autostart.installed),
    restarted: false,
  }

  if (!hasUpdate) {
    return {
      applied: false,
      updated: false,
      upToDate: true,
      currentVersion,
      latestVersion,
      installMethod,
      daemon: daemonBase,
      message: `当前已是最新版本 v${currentVersion}。`,
    }
  }

  if (!params.apply) {
    return {
      applied: false,
      updated: false,
      upToDate: false,
      currentVersion,
      latestVersion,
      installMethod,
      commandDisplay: invocation?.display,
      daemon: daemonBase,
      message: installMethod.supported
        ? `发现新版本 v${currentVersion} → v${latestVersion}（安装方式：${installMethod.kind}），追加 --apply --yes 执行升级。`
        : `发现新版本 v${currentVersion} → v${latestVersion}。${installMethod.hint ?? ''}`,
    }
  }

  if (!installMethod.supported || !invocation) {
    const err = new Error(
      installMethod.hint ?? '当前安装方式不支持自动原地升级。',
    ) as Error & { hint?: string }
    err.hint = installMethod.hint
    throw err
  }

  if (daemonBase.wasRunning) {
    await stopDaemonGracefully(params.repositoryRoot)
  }

  const upgradeRes = await execSilent(invocation.command, invocation.args, 120_000)
  if (upgradeRes.code !== 0) {
    const permissionDenied = /EACCES|EPERM|permission denied/iu.test(upgradeRes.stderr)
    const err = new Error(
      `升级失败（${invocation.display}）：${upgradeRes.stderr || upgradeRes.stdout || `退出码 ${upgradeRes.code}`}`,
    ) as Error & { hint?: string }
    const hints: string[] = []
    if (permissionDenied) {
      hints.push('全局目录缺少写入权限，建议调整 npm prefix 或改用 nvm/fnm/volta，不建议直接 sudo 覆盖。')
    }
    if (daemonBase.wasRunning) {
      hints.push('原后台同步守护进程已在升级前停止，请按需运行 agentweave remote watch 或 agentweave remote autostart enable 重新拉起。')
    }
    if (hints.length) err.hint = hints.join(' ')
    throw err
  }

  const verified = await invokeInstalledAgentweave(['--version'], 15_000)
  const verifiedVersion =
    verified.code === 0 ? verified.stdout.trim().replace(/^v/i, '') : undefined

  const daemonResult: NonNullable<SelfUpdateResult['daemon']> = { ...daemonBase }
  if (daemonBase.autostartInstalled) {
    const interval = remoteStatus?.config?.pollIntervalSec ?? 60
    const restartRes = await invokeInstalledAgentweave(
      [
        'remote',
        'autostart',
        'enable',
        '--root',
        params.repositoryRoot,
        '--interval',
        String(interval),
        '--json',
      ],
      20_000,
    )
    if (restartRes.code === 0) {
      daemonResult.restarted = true
    } else {
      daemonResult.error =
        restartRes.stderr || restartRes.stdout || '新版守护进程重启失败'
      daemonResult.hint = '请手动运行 agentweave remote autostart enable 重新拉起新版守护进程。'
    }
  } else if (daemonBase.wasRunning) {
    daemonResult.hint = '旧后台守护进程已停止，请按需重新运行 agentweave remote watch。'
  }

  const shadowWarning =
    verifiedVersion && verifiedVersion !== latestVersion
      ? `（提示：PATH 上解析到的版本为 v${verifiedVersion}，可能存在多个全局安装副本）`
      : ''

  return {
    applied: true,
    updated: true,
    upToDate: false,
    currentVersion,
    latestVersion,
    verifiedVersion,
    installMethod,
    commandDisplay: invocation.display,
    daemon: daemonResult,
    message: `已升级 @agentweave/cli：v${currentVersion} → v${latestVersion}${shadowWarning}`,
  }
}
