import { execFile, type ExecFileOptions } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const WINDOWS_BATCH_RE = /\.(cmd|bat)$/iu
const WINDOWS_CMD_META_RE = /([()%!^"<>&|])/gu
const UNSAFE_ARG_CONTROL_RE = /[\0\r\n]/u
const UNSAFE_COMMAND_CHAR_RE = /[\0\r\n"]/u

export type CrossPlatformExecOptions = Omit<
  ExecFileOptions,
  'shell' | 'windowsVerbatimArguments'
> & {
  encoding?: BufferEncoding
}

export type CrossPlatformExecResult = {
  stdout: string
  stderr: string
}

export type WindowsBatchExecSpec = {
  file: string
  args: string[]
  windowsVerbatimArguments: true
}

export function isWindowsBatchFile(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'win32' && WINDOWS_BATCH_RE.test(filePath.trim())
}

/**
 * Escapes an argument for invocation through `cmd.exe /d /s /c`, following the
 * cross-spawn two-pass quoting rules (MSVC CRT quoting + cmd.exe meta-char escaping).
 *
 * When invoking `.cmd`/`.bat` scripts (which forward `%*` to a child executable such
 * as `node.exe`), `doubleEscapeMetaChars` must be `true` so meta-characters survive
 * both `cmd.exe` passes intact without interpretation or injection.
 */
export function escapeWindowsCmdArg(
  value: string,
  doubleEscapeMetaChars = true,
): string {
  const arg = String(value)
  if (UNSAFE_ARG_CONTROL_RE.test(arg)) {
    throw new Error('Windows 批处理命令参数不能包含换行符或空字符')
  }
  let escaped = arg.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\*)$/gu, '$1$1')
  escaped = `"${escaped}"`
  escaped = escaped.replace(WINDOWS_CMD_META_RE, '^$1')
  if (doubleEscapeMetaChars) {
    escaped = escaped.replace(WINDOWS_CMD_META_RE, '^$1')
  }
  return escaped
}

/**
 * Builds the `cmd.exe /d /s /c` invocation spec for executing a Windows `.cmd`/`.bat`
 * shim safely without `shell: true` (avoiding CVE-2024-27980 `EINVAL` and Node 24
 * `DEP0190` deprecation warnings while preserving spaces and special characters).
 */
export function buildWindowsBatchExecSpec(
  command: string,
  args: readonly string[],
  comspec?: string,
): WindowsBatchExecSpec {
  if (!command.trim() || UNSAFE_COMMAND_CHAR_RE.test(command)) {
    throw new Error(`Windows 批处理命令路径包含非法字符：${command}`)
  }
  const escapedCommand = `"${command.replaceAll('%', '"^%"')}"`
  const shellCommand = [
    escapedCommand,
    ...args.map((arg) => escapeWindowsCmdArg(arg, true)),
  ].join(' ')
  const shell =
    comspec?.trim() ||
    (process.env.ComSpec && process.env.ComSpec.trim()) ||
    'cmd.exe'
  return {
    file: shell,
    args: ['/d', '/s', '/c', `"${shellCommand}"`],
    windowsVerbatimArguments: true,
  }
}

export async function execFileCrossPlatform(
  command: string,
  args: readonly string[],
  options: CrossPlatformExecOptions = {},
): Promise<CrossPlatformExecResult> {
  const baseOptions: ExecFileOptions = {
    ...options,
    encoding: options.encoding ?? 'utf8',
    windowsHide: options.windowsHide ?? true,
  }

  if (isWindowsBatchFile(command)) {
    const spec = buildWindowsBatchExecSpec(command, args)
    const result = await execFileAsync(spec.file, spec.args, {
      ...baseOptions,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    })
    return {
      stdout: String(result.stdout ?? ''),
      stderr: String(result.stderr ?? ''),
    }
  }

  const result = await execFileAsync(command, [...args], baseOptions)
  return {
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  }
}

export function formatExecErrorDetail(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'stderr' in error &&
    typeof error.stderr === 'string' &&
    error.stderr.trim()
  ) {
    const lines = error.stderr
      .trim()
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line && !/^Node\.js v[\d.]+$/u.test(line))
    const errorLine = [...lines]
      .reverse()
      .find((line) => /^[A-Za-z]*Error:/u.test(line))
    return errorLine ?? lines.at(-1) ?? error.stderr.trim()
  }
  return error instanceof Error ? error.message : String(error)
}
