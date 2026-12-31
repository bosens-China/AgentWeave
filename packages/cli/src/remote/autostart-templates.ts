import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const WINDOWS_TASK_NAME = 'AgentWeaveRemoteSync'
export const MACOS_LABEL = 'dev.agentweave.remote-sync'
export const LINUX_SERVICE_NAME = 'agentweave-remote-sync.service'
export const MIN_POLL_INTERVAL_SEC = 15
export const MAX_POLL_INTERVAL_SEC = 86_400

const FNM_MULTISHELL_RE = /fnm_multishells(?:\/|$)/iu

export function resolveStableExecutablePath(rawPath: string): string {
  const resolved = resolve(rawPath)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

function stripIllegalXmlChars(value: string): string {
  let out = ''
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    const valid =
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    if (valid && code !== 0x7f) out += ch
  }
  return out
}

function escapeXml(value: string): string {
  return stripIllegalXmlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function quoteSystemdArg(
  value: string,
  options?: { escapeDollar?: boolean },
): string {
  const sanitized = value.replaceAll('\r', '').replaceAll('\n', '')
  let escaped = sanitized
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('%', '%%')
  if (options?.escapeDollar) {
    escaped = escaped.replaceAll('$', () => '$$')
  }
  return `"${escaped}"`
}

function quoteVbsString(value: string): string {
  const sanitized = value.replaceAll('\r', '').replaceAll('\n', '')
  return `"${sanitized.replaceAll('"', '""')}"`
}

function quoteVbsArg(value: string): string {
  const sanitized = value.replaceAll('\r', '').replaceAll('\n', '')
  const win32 = sanitized
    .replace(/(\\*)"/gu, '$1$1\\"')
    .replace(/(\\+)$/u, '$1$1')
  return `"${win32}"`.replaceAll('"', '""')
}

export function clampPollIntervalSec(pollIntervalSec = 60): number {
  const n = Math.floor(pollIntervalSec)
  if (!Number.isFinite(n) || n < MIN_POLL_INTERVAL_SEC)
    return MIN_POLL_INTERVAL_SEC
  if (n > MAX_POLL_INTERVAL_SEC) return MAX_POLL_INTERVAL_SEC
  return n
}

export function buildAutostartPath(params: {
  currentPath?: string
  home: string
  platform: NodeJS.Platform
  nodeBinDir?: string
  onWarning?: (warning: string) => void
}): string {
  const sep = params.platform === 'win32' ? ';' : ':'
  const fallbacks =
    params.platform === 'darwin'
      ? [
          '/opt/homebrew/bin',
          '/opt/homebrew/sbin',
          '/usr/local/bin',
          join(params.home, '.local', 'bin'),
          join(params.home, '.cargo', 'bin'),
          '/usr/bin',
          '/bin',
          '/usr/sbin',
          '/sbin',
        ]
      : params.platform === 'linux'
        ? [
            join(params.home, '.local', 'bin'),
            '/usr/local/bin',
            join(params.home, '.cargo', 'bin'),
            '/usr/bin',
            '/bin',
            '/usr/sbin',
            '/sbin',
          ]
        : []
  const rawEntries = [
    ...(params.currentPath ? params.currentPath.split(sep) : []),
    ...(params.nodeBinDir ? [params.nodeBinDir] : []),
    ...fallbacks,
  ]
  const seen = new Set<string>()
  const result: string[] = []
  let warnedFnmMultishell = false
  for (const entry of rawEntries) {
    let candidate = entry.trim()
    if (!candidate) continue
    if (FNM_MULTISHELL_RE.test(candidate.replaceAll('\\', '/'))) {
      let resolvedPersistent: string | undefined
      try {
        const real = realpathSync(candidate)
        if (!FNM_MULTISHELL_RE.test(real.replaceAll('\\', '/'))) {
          resolvedPersistent = real
        }
      } catch {
        // Ephemeral session path cannot be resolved; drop it.
      }
      if (!warnedFnmMultishell) {
        warnedFnmMultishell = true
        params.onWarning?.(
          resolvedPersistent
            ? `已将临时 fnm_multishells 会话目录解析为持久路径（${resolvedPersistent}）；切换 Node 版本后请重新运行 agentweave remote autostart enable。`
            : '已自动从自启 PATH 中跳过临时 fnm_multishells 会话目录；请确保所选 Node 路径为持久路径，或在切换 Node 版本后重新运行 agentweave remote autostart enable。',
        )
      }
      if (!resolvedPersistent) continue
      candidate = resolvedPersistent
    }
    const key =
      params.platform === 'win32' ? candidate.toLowerCase() : candidate
    if (seen.has(key)) continue
    seen.add(key)
    result.push(candidate)
  }
  return result.join(sep)
}

export function resolveAutostartPaths(options: {
  home?: string
  repositoryRoot: string
  pollIntervalSec?: number
  nodePath?: string
  cliPath?: string
  platform?: NodeJS.Platform
  envPath?: string
  agentweaveHome?: string
}) {
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  const rawNodePath = options.nodePath ?? process.execPath
  const nodePath = resolveStableExecutablePath(rawNodePath)
  const rawCliPath = options.cliPath ?? process.argv[1] ?? ''
  const cliPath = rawCliPath ? resolveStableExecutablePath(rawCliPath) : ''
  const watchArgs = buildWatchArgs(
    options.repositoryRoot,
    options.pollIntervalSec ?? 60,
  )
  const warnings: string[] = []
  const nodeBinDir = dirname(nodePath)
  const envPath =
    platform === 'darwin' || platform === 'linux'
      ? buildAutostartPath({
          currentPath: options.envPath ?? process.env.PATH,
          home,
          platform,
          nodeBinDir,
          onWarning: (warning) => warnings.push(warning),
        })
      : undefined
  const agentweaveHome = options.agentweaveHome ?? process.env.AGENTWEAVE_HOME
  const volatileNodeHint = detectVolatileNodeHint(nodePath)
  if (volatileNodeHint) warnings.push(volatileNodeHint)
  // Separate launchd stdout/stderr log from daemon's own remote.log to avoid duplicate lines and truncate races.
  const logPath = join(options.repositoryRoot, 'remote-launchd.log')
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

export function detectVolatileNodeHint(nodePath: string): string | undefined {
  const normalized = nodePath.replaceAll('\\', '/').toLowerCase()
  const match =
    /\/(?:\.nvm|nvm|\.fnm|fnm|fnm_multishells|\.asdf|asdf|\.mise|mise|\.nodenv)\//u.exec(
      normalized,
    )
  if (!match) return undefined
  return `当前开机自启固定使用版本管理器中的 Node（${nodePath}）；日后切换或卸载该 Node 版本后，请重新运行 agentweave remote autostart enable 刷新自启路径。`
}

export function buildWatchArgs(
  repositoryRoot: string,
  pollIntervalSec = 60,
): string[] {
  return [
    'remote',
    'watch',
    '--root',
    resolve(repositoryRoot),
    '--interval',
    String(clampPollIntervalSec(pollIntervalSec)),
  ]
}

export function buildMacosLaunchdPlist(params: {
  nodePath: string
  cliPath: string
  watchArgs: string[]
  logPath: string
  envPath?: string
  agentweaveHome?: string
}): string {
  const args = [params.nodePath, params.cliPath, ...params.watchArgs]
  const argXml = args
    .map((item) => `    <string>${escapeXml(item)}</string>`)
    .join('\n')
  const envEntries: Array<[string, string]> = []
  if (params.envPath) envEntries.push(['PATH', params.envPath])
  if (params.agentweaveHome)
    envEntries.push(['AGENTWEAVE_HOME', params.agentweaveHome])
  const envXml = envEntries.length
    ? `\n  <key>EnvironmentVariables</key>\n  <dict>\n${envEntries
        .map(
          ([k, v]) =>
            `    <key>${escapeXml(k)}</key>\n    <string>${escapeXml(v)}</string>`,
        )
        .join('\n')}\n  </dict>`
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MACOS_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>${envXml}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(params.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(params.logPath)}</string>
</dict>
</plist>
`
}

export function buildLinuxSystemdUnit(params: {
  nodePath: string
  cliPath: string
  watchArgs: string[]
  envPath?: string
  agentweaveHome?: string
}): string {
  const execStart = [params.nodePath, params.cliPath, ...params.watchArgs]
    .map((arg) => quoteSystemdArg(arg, { escapeDollar: true }))
    .join(' ')
  const envLines: string[] = []
  if (params.envPath) {
    envLines.push(`Environment=${quoteSystemdArg(`PATH=${params.envPath}`)}`)
  }
  if (params.agentweaveHome) {
    envLines.push(
      `Environment=${quoteSystemdArg(`AGENTWEAVE_HOME=${params.agentweaveHome}`)}`,
    )
  }
  const envBlock = envLines.length ? `${envLines.join('\n')}\n` : ''
  return `[Unit]
Description=AgentWeave Remote Git Sync Daemon
After=network-online.target

[Service]
Type=simple
${envBlock}ExecStart=${execStart}
Restart=on-failure
RestartSec=15

[Install]
WantedBy=default.target
`
}

export function buildWindowsVbsLauncher(params: {
  nodePath: string
  cliPath: string
  watchArgs: string[]
  agentweaveHome?: string
}): string {
  const command = [params.nodePath, params.cliPath, ...params.watchArgs]
    .map(quoteVbsArg)
    .join(' ')
  const lines = ['Set WshShell = CreateObject("WScript.Shell")']
  if (params.agentweaveHome) {
    lines.push(
      `WshShell.Environment("PROCESS")("AGENTWEAVE_HOME") = ${quoteVbsString(params.agentweaveHome)}`,
    )
  }
  lines.push(`WshShell.Run "${command}", 0, False`, '')
  return lines.join('\r\n')
}
