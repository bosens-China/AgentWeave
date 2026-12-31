import { spawn } from 'node:child_process'

const DETECT_TIMEOUT_MS = 2_000

function execQuiet(
  command: string,
  args: string[],
  timeoutMs = DETECT_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      if (code !== 0) return finish(null)
      finish(Buffer.concat(chunks).toString('utf8'))
    })
  })
}

export function parseMacosLockOutput(output: string): boolean {
  return /"CGSSessionScreenIsLocked"\s*=\s*Yes\b/u.test(output)
}

export function parseWindowsLockOutput(output: string): boolean {
  return /\bLogonUI\.exe\b/iu.test(output)
}

export function parseLinuxLockOutput(output: string): boolean {
  return /^yes$/iu.test(output.trim())
}

export async function isScreenLocked(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (env.AGENTWEAVE_DISABLE_LOCK_DETECT === '1') return false

  if (platform === 'darwin') {
    const out = await execQuiet('ioreg', ['-n', 'Root', '-d1'])
    return out ? parseMacosLockOutput(out) : false
  }

  if (platform === 'win32') {
    const out = await execQuiet('tasklist', [
      '/FI',
      'IMAGENAME eq LogonUI.exe',
      '/NH',
    ])
    return out ? parseWindowsLockOutput(out) : false
  }

  if (platform === 'linux') {
    const sessionId = env.XDG_SESSION_ID?.trim()
    if (!sessionId) return false
    const out = await execQuiet('loginctl', [
      'show-session',
      sessionId,
      '-p',
      'LockedHint',
      '--value',
    ])
    return out ? parseLinuxLockOutput(out) : false
  }

  return false
}
