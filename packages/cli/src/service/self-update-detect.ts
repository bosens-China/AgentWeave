import { accessSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const CLI_PACKAGE_NAME = '@agentweave/cli'
export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

export type InstallMethodKind =
  | 'npm'
  | 'pnpm'
  | 'bun'
  | 'volta'
  | 'yarn'
  | 'yarn-berry'
  | 'local-dev'
  | 'ephemeral'
  | 'unknown'

export type DetectedInstallMethod = {
  kind: InstallMethodKind
  supported: boolean
  entryPath: string
  hint?: string
}

function fileExists(path: string): boolean {
  try {
    accessSync(path)
    return true
  } catch {
    return false
  }
}

function normalizeForMatch(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase()
}

function isLocalWorkspaceCheckout(resolvedPath: string): boolean {
  let current = dirname(resolvedPath)
  for (let depth = 0; depth < 6; depth += 1) {
    if (
      fileExists(join(current, 'pnpm-workspace.yaml')) &&
      fileExists(join(current, 'packages', 'core', 'package.json'))
    ) {
      return true
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return false
}

export function detectInstallMethod(
  rawEntryPath: string = process.argv[1] ?? '',
  env: NodeJS.ProcessEnv = process.env,
): DetectedInstallMethod {
  const isForeignWindowsPath =
    process.platform !== 'win32' && /^[A-Za-z]:[\\/]/u.test(rawEntryPath)
  let entryPath = rawEntryPath
    ? isForeignWindowsPath
      ? rawEntryPath
      : resolve(rawEntryPath)
    : ''
  if (entryPath && !isForeignWindowsPath) {
    try {
      entryPath = realpathSync(entryPath)
    } catch {
      // Keep resolved path when realpath is unavailable (e.g., unit tests).
    }
  }
  const lower = normalizeForMatch(entryPath)

  if (!entryPath) {
    return {
      kind: 'unknown',
      supported: false,
      entryPath,
      hint: '无法定位当前 CLI 入口路径，请手动使用你的包管理器升级 @agentweave/cli。',
    }
  }
  if (
    lower.endsWith('.ts') ||
    (!isForeignWindowsPath && isLocalWorkspaceCheckout(entryPath))
  ) {
    return {
      kind: 'local-dev',
      supported: false,
      entryPath,
      hint: '当前正在本地开发仓库中运行，请使用 git pull && pnpm build 更新。',
    }
  }
  if (
    lower.includes('/_npx/') ||
    lower.includes('/dlx-') ||
    lower.includes('/bunx-') ||
    lower.includes('/.npm/_npx/')
  ) {
    return {
      kind: 'ephemeral',
      supported: false,
      entryPath,
      hint: '当前通过临时缓存（npx / dlx / bunx）运行，请改用 npx @agentweave/cli@latest 或先全局安装。',
    }
  }

  const voltaHome = env.VOLTA_HOME ? normalizeForMatch(env.VOLTA_HOME) : ''
  if (
    (voltaHome && lower.startsWith(voltaHome)) ||
    lower.includes('/.volta/')
  ) {
    return { kind: 'volta', supported: true, entryPath }
  }

  const bunInstall = env.BUN_INSTALL ? normalizeForMatch(env.BUN_INSTALL) : ''
  if (
    (bunInstall && lower.startsWith(bunInstall)) ||
    lower.includes('/.bun/install/global/')
  ) {
    return { kind: 'bun', supported: true, entryPath }
  }

  const pnpmHome = env.PNPM_HOME ? normalizeForMatch(env.PNPM_HOME) : ''
  if (
    (pnpmHome && lower.startsWith(pnpmHome)) ||
    lower.includes('/pnpm/global/') ||
    lower.includes('/appdata/local/pnpm/') ||
    lower.includes('/library/pnpm/')
  ) {
    return { kind: 'pnpm', supported: true, entryPath }
  }

  if (lower.includes('/yarn/global/') || lower.includes('/yarn/data/global/')) {
    return { kind: 'yarn', supported: true, entryPath }
  }

  if (lower.includes('/node_modules/@agentweave/cli/')) {
    return { kind: 'npm', supported: true, entryPath }
  }

  return {
    kind: 'unknown',
    supported: false,
    entryPath,
    hint: `未识别到受支持的包管理器安装路径（${entryPath}），请手动执行对应包管理器升级命令。`,
  }
}

export function resolveSiblingNpmCli(nodePath: string): string | undefined {
  const dir = dirname(nodePath)
  const candidates = [
    join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  return candidates.find((candidate) => fileExists(candidate))
}

export function buildUpgradeInvocation(
  method: InstallMethodKind,
  version: string,
  options: { platform?: NodeJS.Platform; nodePath?: string } = {},
): { command: string; args: string[]; display: string } {
  if (!SEMVER_RE.test(version)) {
    throw new Error(`无效的目标版本号：${version}`)
  }
  const spec = `${CLI_PACKAGE_NAME}@${version}`
  const platform = options.platform ?? process.platform
  const nodePath = options.nodePath ?? process.execPath

  if (method === 'volta') {
    return {
      command: platform === 'win32' ? 'volta.exe' : 'volta',
      args: ['install', spec],
      display: `volta install ${spec}`,
    }
  }
  if (method === 'bun') {
    return {
      command: platform === 'win32' ? 'bun.exe' : 'bun',
      args: ['add', '-g', spec],
      display: `bun add -g ${spec}`,
    }
  }
  if (method === 'pnpm') {
    return platform === 'win32'
      ? {
          command: 'cmd.exe',
          args: ['/d', '/s', '/c', 'pnpm.cmd', 'add', '-g', spec],
          display: `pnpm add -g ${spec}`,
        }
      : {
          command: 'pnpm',
          args: ['add', '-g', spec],
          display: `pnpm add -g ${spec}`,
        }
  }
  if (method === 'yarn') {
    return platform === 'win32'
      ? {
          command: 'cmd.exe',
          args: ['/d', '/s', '/c', 'yarn.cmd', 'global', 'add', spec],
          display: `yarn global add ${spec}`,
        }
      : {
          command: 'yarn',
          args: ['global', 'add', spec],
          display: `yarn global add ${spec}`,
        }
  }

  const npmCli = resolveSiblingNpmCli(nodePath)
  if (npmCli) {
    return {
      command: nodePath,
      args: [npmCli, 'install', '-g', spec],
      display: `npm install -g ${spec}`,
    }
  }
  return platform === 'win32'
    ? {
        command: 'cmd.exe',
        args: ['/d', '/s', '/c', 'npm.cmd', 'install', '-g', spec],
        display: `npm install -g ${spec}`,
      }
    : {
        command: 'npm',
        args: ['install', '-g', spec],
        display: `npm install -g ${spec}`,
      }
}
