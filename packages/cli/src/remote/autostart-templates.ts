import { resolve } from 'node:path'

export const WINDOWS_TASK_NAME = 'AgentWeaveRemoteSync'
export const MACOS_LABEL = 'dev.agentweave.remote-sync'
export const LINUX_SERVICE_NAME = 'agentweave-remote-sync.service'

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function quoteSystemdArg(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function quoteVbsArg(value: string): string {
  return `""${value.replaceAll('"', '""')}""`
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
    String(Math.max(15, Math.floor(pollIntervalSec))),
  ]
}

export function buildMacosLaunchdPlist(params: {
  nodePath: string
  cliPath: string
  watchArgs: string[]
  logPath: string
}): string {
  const args = [params.nodePath, params.cliPath, ...params.watchArgs]
  const argXml = args
    .map((item) => `    <string>${escapeXml(item)}</string>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MACOS_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>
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
}): string {
  const execStart = [params.nodePath, params.cliPath, ...params.watchArgs]
    .map(quoteSystemdArg)
    .join(' ')
  return `[Unit]
Description=AgentWeave Remote Git Sync Daemon
After=network-online.target

[Service]
Type=simple
ExecStart=${execStart}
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
}): string {
  const command = [params.nodePath, params.cliPath, ...params.watchArgs]
    .map(quoteVbsArg)
    .join(' ')
  return [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run "${command}", 0, False`,
    '',
  ].join('\r\n')
}
