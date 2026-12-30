import { spawn } from 'node:child_process'

export type DesktopNotification = {
  title: string
  message: string
}

export type Notifier = (notification: DesktopNotification) => Promise<boolean>

// Registered built-in PowerShell AppUserModelId so Windows 10/11 actually displays the Toast.
const WINDOWS_POWERSHELL_AUMID =
  '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'

function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
}

function escapeXml(value: string): string {
  return stripControlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function buildWindowsToastScript(title: string, message: string): string {
  const safeTitle = escapeXml(title)
  const safeMessage = escapeXml(message)
  return [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$xml.LoadXml('<toast><visual><binding template="ToastText02"><text id="1">${safeTitle}</text><text id="2">${safeMessage}</text></binding></visual></toast>')`,
    '$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)',
    `$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${WINDOWS_POWERSHELL_AUMID}')`,
    '$notifier.Show($toast)',
  ].join('\n')
}

function spawnQuiet(
  command: string,
  args: string[],
  timeoutMs = 5_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const child = spawn(command, args, {
      stdio: 'ignore',
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      child.kill()
      done(false)
    }, timeoutMs)
    child.on('error', () => done(false))
    child.on('close', (code) => done(code === 0))
  })
}

export async function sendNativeNotification(
  notification: DesktopNotification,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (process.env.AGENTWEAVE_DISABLE_NOTIFY === '1') return false
  const title = stripControlChars(notification.title.trim()) || 'AgentWeave'
  const message = stripControlChars(notification.message.trim())
  if (!message) return false

  if (platform === 'darwin') {
    const script =
      'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run'
    return spawnQuiet('osascript', ['-e', script, '--', title, message], 6_000)
  }

  if (platform === 'win32') {
    const ps = buildWindowsToastScript(title, message)
    const encoded = Buffer.from(ps, 'utf16le').toString('base64')
    return spawnQuiet(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        encoded,
      ],
      12_000,
    )
  }

  if (platform === 'linux') {
    return spawnQuiet('notify-send', ['--app-name=AgentWeave', title, message], 6_000)
  }

  return false
}
