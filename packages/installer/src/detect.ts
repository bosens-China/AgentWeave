import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import type { BuildTargetInstallPlan } from '@agentweave/protocol'
import { constants } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  delimiter,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path'

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    await access(
      filePath,
      process.platform === 'win32' ? constants.F_OK : constants.X_OK,
    )
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

export async function findExecutable(
  commands: string[],
  home: string,
): Promise<string | null> {
  const currentUser = resolve(home) === resolve(homedir())
  const searchDirs = new Set<string>(
    currentUser
      ? (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
      : [],
  )
  for (const rel of ['.local/bin', 'bin', '.bun/bin']) {
    searchDirs.add(join(home, rel))
  }
  if (process.platform === 'win32') {
    searchDirs.add(join(home, 'AppData/Roaming/npm'))
    searchDirs.add(join(home, 'AppData/Local/pnpm'))
  }
  if (process.platform === 'darwin' && commands.includes('codex')) {
    searchDirs.add(join(home, 'Applications/Codex.app/Contents/Resources'))
    if (currentUser) {
      searchDirs.add('/Applications/Codex.app/Contents/Resources')
      searchDirs.add(
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
      )
    }
  }
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
  for (const dir of searchDirs) {
    for (const cmd of commands) {
      for (const ext of exts) {
        const candidate = join(dir, `${cmd}${ext}`)
        if (await isExecutableFile(candidate)) return candidate
      }
    }
  }
  return null
}

function envDir(home: string, variable: string, fallback: string): string {
  const configured =
    resolve(home) === resolve(homedir()) ? process.env[variable] : undefined
  return configured && isAbsolute(configured)
    ? resolve(configured)
    : resolve(home, fallback)
}

export async function resolveAntigravityRoot(home: string): Promise<string> {
  const gemini = join(resolve(home), '.gemini')
  const legacy = join(gemini, 'antigravity')
  const modern = join(gemini, 'config')
  if (
    (await pathExists(join(legacy, 'skills'))) &&
    !(await pathExists(join(modern, '.migrated'))) &&
    !(await pathExists(join(modern, 'skills')))
  ) {
    return legacy
  }
  return modern
}

export async function resolveBuiltinTargetRoot(
  targetId: 'codex' | 'claude' | 'cursor' | 'antigravity' | 'pi',
  home: string,
): Promise<string> {
  if (targetId === 'codex') return envDir(home, 'CODEX_HOME', '.codex')
  if (targetId === 'claude') return envDir(home, 'CLAUDE_CONFIG_DIR', '.claude')
  if (targetId === 'cursor') return join(resolve(home), '.cursor')
  if (targetId === 'pi') return envDir(home, 'PI_CODING_AGENT_DIR', '.pi/agent')
  return resolveAntigravityRoot(home)
}

export function resolveSafeSubpath(
  baseDir: string,
  relPath: string,
  label: string,
): string {
  const cleaned = relPath.trim().replace(/\\/g, '/')
  if (!cleaned || cleaned === '.') return resolve(baseDir)
  if (
    cleaned.startsWith('/') ||
    cleaned.includes('\0') ||
    cleaned.split('/').some((part) => part === '..')
  ) {
    throw new Error(`${label} 包含非法路径段：${relPath}`)
  }
  const absBase = resolve(baseDir)
  const resolved = resolve(absBase, cleaned)
  const rel = relative(absBase, resolved)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} 超出允许目录范围：${relPath}`)
  }
  return resolved
}

/**
 * Expand `~/`, `{{codexRoot}}`, `{{piRoot}}`, `{{antigravityRoot}}`, and `{{pluginName}}`
 * placeholders and strictly enforce that the resolved target stays inside a subdirectory
 * of `home` (or inside an explicitly configured external `CODEX_HOME` / `PI_CODING_AGENT_DIR`).
 */
export async function resolveSafeHomePath(
  home: string,
  template: string,
  pluginName: string,
  label: string,
): Promise<string> {
  const absHome = resolve(home)
  const trimmed = template.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(`${label} 路径无效：${template}`)
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(pluginName)) {
    throw new Error(`插件名称包含非法路径字符：${pluginName}`)
  }

  let expanded = trimmed.replaceAll('{{pluginName}}', pluginName)
  for (const [token, targetId] of [
    ['{{codexRoot}}', 'codex'],
    ['{{piRoot}}', 'pi'],
  ] as const) {
    if (!expanded.includes(token)) continue
    const targetRoot = await resolveBuiltinTargetRoot(targetId, absHome)
    if (expanded.startsWith(`${token}/`) || expanded.startsWith(`${token}\\`)) {
      const relToHome = relative(absHome, targetRoot)
      const insideHome = Boolean(
        relToHome &&
        relToHome !== '.' &&
        !relToHome.startsWith('..') &&
        !isAbsolute(relToHome),
      )
      if (!insideHome) {
        return resolveSafeTargetPath(
          targetRoot,
          expanded.slice(token.length + 1),
          label,
        )
      }
    }
    expanded = expanded.replaceAll(token, targetRoot)
  }
  if (expanded.includes('{{antigravityRoot}}')) {
    const agyRoot = await resolveAntigravityRoot(absHome)
    expanded = expanded.replaceAll('{{antigravityRoot}}', agyRoot)
  }

  let resolved: string
  if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    resolved = resolve(absHome, expanded.slice(2))
  } else if (isAbsolute(expanded)) {
    resolved = resolve(expanded)
  } else {
    throw new Error(`${label} 必须是以 ~/ 开头的用户全局路径：${template}`)
  }

  const rel = relative(absHome, resolved)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} 不能指向用户主目录之外或主目录本身：${template}`)
  }
  let current = absHome
  let canonicalHome: string | undefined
  for (const part of rel.split(sep)) {
    current = join(current, part)
    let info
    try {
      info = await lstat(current)
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        break
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      canonicalHome ??= await realpath(absHome)
      const target = await realpath(current).catch((cause: unknown) => {
        throw new Error(label + ' 无法解析符号链接：' + current, { cause })
      })
      const linkRelative = relative(canonicalHome, target)
      if (
        linkRelative === '..' ||
        linkRelative.startsWith('..' + sep) ||
        isAbsolute(linkRelative) ||
        (!linkRelative && current === resolved)
      ) {
        throw new Error(label + ' 符号链接超出用户主目录边界：' + current)
      }
      info = await stat(current)
    }
    if (current !== resolved && !info.isDirectory()) {
      throw new Error(label + ' 的父路径不是目录：' + current)
    }
  }
  return resolved
}

/**
 * Safely resolve a relative path strictly inside `baseRoot` (used when
 * `CODEX_HOME` / `CLAUDE_CONFIG_DIR` points outside `$HOME`).
 */
export async function resolveSafeTargetPath(
  baseRoot: string,
  relPath: string,
  label: string,
): Promise<string> {
  const absBase = resolve(baseRoot)
  if (absBase === parse(absBase).root) {
    throw new Error(`${label} 的目标根目录不能为文件系统根目录：${baseRoot}`)
  }
  const resolved = resolveSafeSubpath(absBase, relPath, label)
  const rel = relative(absBase, resolved)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} 不能指向目标根目录之外或目录本身：${relPath}`)
  }

  let baseInfo
  try {
    baseInfo = await lstat(absBase)
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return resolved
    }
    throw error
  }
  if (baseInfo.isSymbolicLink()) {
    throw new Error(`${label} 的目标根目录不能是符号链接：${absBase}`)
  }
  if (!baseInfo.isDirectory()) {
    throw new Error(`${label} 的目标根目录不是目录：${absBase}`)
  }

  const canonicalBase = await realpath(absBase)
  let current = absBase
  for (const part of rel.split(sep)) {
    current = join(current, part)
    let info
    try {
      info = await lstat(current)
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        break
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      const target = await realpath(current).catch((cause: unknown) => {
        throw new Error(label + ' 无法解析符号链接：' + current, { cause })
      })
      const linkRelative = relative(canonicalBase, target)
      if (
        linkRelative === '..' ||
        linkRelative.startsWith('..' + sep) ||
        isAbsolute(linkRelative) ||
        (!linkRelative && current === resolved)
      ) {
        throw new Error(label + ' 符号链接超出目标目录边界：' + current)
      }
      info = await stat(current)
    }
    if (current !== resolved && !info.isDirectory()) {
      throw new Error(label + ' 的父路径不是目录：' + current)
    }
  }
  return resolved
}

export async function detectInstalledTarget(
  targetId: string,
  plan: BuildTargetInstallPlan | undefined,
  home: string,
): Promise<boolean> {
  const absHome = resolve(home)
  const official = PLATFORM_ADAPTERS.find((adapter) => adapter.id === targetId)
  const commands = official?.detect?.commands ?? plan?.detectCommands ?? []
  if (commands.length && (await findExecutable(commands, absHome))) {
    return true
  }

  if (official) {
    const apps: Record<string, string> = {
      codex: 'Codex',
      cursor: 'Cursor',
      antigravity: 'Antigravity',
    }
    const app = apps[targetId]
    if (!app) return false
    if (process.platform === 'darwin') {
      for (const base of [
        join(absHome, 'Applications'),
        ...(absHome === resolve(homedir()) ? ['/Applications'] : []),
      ]) {
        const plist = join(base, app + '.app/Contents/Info.plist')
        if (
          await stat(plist).then(
            (info) => info.isFile(),
            () => false,
          )
        )
          return true
      }
    }
    return (
      process.platform === 'win32' &&
      isExecutableFile(
        join(absHome, 'AppData/Local/Programs', app, app + '.exe'),
      )
    )
  }

  const candidates = plan?.detectPaths?.length
    ? plan.detectPaths
    : plan?.root
      ? [plan.root]
      : []

  for (const raw of candidates) {
    try {
      const resolved = await resolveSafeHomePath(
        absHome,
        raw,
        'detect',
        'detectPath',
      )
      if (await pathExists(resolved)) return true
    } catch {
      // Ignore malformed detect path hints during detection.
    }
  }

  return false
}
