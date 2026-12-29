import type { Candidate, GlobalHookSnapshot } from '@agentweave/protocol'

const BARE_INTERPRETERS = new Set(['node', 'npx', 'python3', 'python'])

const VERSION_MANAGER_ENV_VARS: ReadonlyArray<readonly [string, string]> = [
  ['FNM_DIR', 'fnm'],
  ['FNM_MULTISHELL_PATH', 'fnm'],
  ['NVM_DIR', 'nvm'],
  ['VOLTA_HOME', 'volta'],
  ['ASDF_DIR', 'asdf'],
  ['ASDF_DATA_DIR', 'asdf'],
  ['MISE_DATA_DIR', 'mise'],
  ['MISE_SHELL', 'mise'],
  ['PYENV_ROOT', 'pyenv'],
]

const VERSION_MANAGER_PATH_RE =
  /(?:^|[\\/])\.?(fnm(?:_multishells)?|nvm|volta|asdf|mise|pyenv)(?:[\\/]|$)/iu

export function detectVersionManagers(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const found = new Set<string>()
  for (const [varName, manager] of VERSION_MANAGER_ENV_VARS) {
    if (env[varName]?.trim()) found.add(manager)
  }
  const rawPath = env.PATH ?? env.Path ?? ''
  if (rawPath) {
    for (const segment of rawPath.split(/[:;]/u)) {
      const match = VERSION_MANAGER_PATH_RE.exec(segment)
      if (!match?.[1]) continue
      const lower = match[1].toLowerCase()
      found.add(lower.startsWith('fnm') ? 'fnm' : lower)
    }
  }
  return [...found]
}

export function extractBareInterpreter(command: string): string | null {
  const trimmed = command.trim()
  if (!trimmed) return null
  const tokens =
    trimmed.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+/gu) ?? []
  let index = 0
  while (index < tokens.length) {
    const unquoted = tokens[index].replace(/^['"]|['"]$/gu, '')
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(unquoted)) {
      index += 1
      continue
    }
    if (unquoted === 'env' || unquoted === '/usr/bin/env') {
      index += 1
      while (index < tokens.length && tokens[index].startsWith('-')) {
        index += 1
      }
      continue
    }
    if (unquoted.includes('/') || unquoted.includes('\\')) return null
    const lower = unquoted.toLowerCase()
    return BARE_INTERPRETERS.has(lower) ? lower : null
  }
  return null
}

export function detectGuiPathWarnings({
  candidates,
  hooks,
  env = process.env,
}: {
  candidates: Candidate[]
  hooks: GlobalHookSnapshot[]
  env?: NodeJS.ProcessEnv
}): string[] {
  const managers = detectVersionManagers(env)
  if (!managers.length) return []

  const interpreters = new Set<string>()
  const sources = new Set<string>()

  for (const candidate of candidates) {
    if (candidate.resource.kind !== 'mcp') continue
    const cmd = candidate.resource.config?.command
    if (typeof cmd !== 'string') continue
    const bare = extractBareInterpreter(cmd)
    if (!bare) continue
    interpreters.add(bare)
    const readers = candidate.readers?.length
      ? candidate.readers
      : [candidate.targetId]
    sources.add(`MCP「${candidate.resource.id}」(${readers.join('、')})`)
  }

  for (const hook of hooks) {
    if (!hook.exists || hook.error) continue
    for (const cmd of hook.commands) {
      if (cmd.disabled) continue
      const bare = extractBareInterpreter(cmd.command)
      if (!bare) continue
      interpreters.add(bare)
      sources.add(`全局 Hook（${hook.targetName} ${cmd.event}）`)
    }
  }

  if (!sources.size) return []

  return [
    `桌面端 PATH 体检：检测到本机使用版本管理器（${managers.join('、')}），但以下配置使用了裸解释器命令（${[...interpreters].join('、')}）：${[...sources].join('、')}。macOS/GUI 桌面端应用（Cursor、Antigravity 等）通常不会继承交互式 Shell 的 PATH，建议改用稳定的绝对路径（例如 /opt/homebrew/bin/node 或非临时目录的解释器绝对路径）。`,
  ]
}
