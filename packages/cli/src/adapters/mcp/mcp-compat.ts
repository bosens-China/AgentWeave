import type { Resource } from '@agentweave/protocol'
import { object } from '../files.js'
import type { Tree } from '../types.js'

const WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:[\\/]/u
const WINDOWS_UNC_RE = /^\\\\[^\\/]+[\\/][^\\/]+/u
const POSIX_KNOWN_ROOT_RE =
  /^\/(?:opt|usr|Users|home|bin|sbin|etc|var|Library|Applications|System|private|nix|snap|run)\//u
const POSIX_NESTED_ABS_RE = /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]/u
const POSIX_BRIDGE_COMMANDS = new Set([
  'wsl',
  'docker',
  'podman',
  'ssh',
  'bash',
  'sh',
])
const STORE_PER_MCP_RE = /^mcp\/([^/]+)\.json$/u
const PLUGIN_MCP_RE = /^plugins\/([^/]+)\/\.?mcp\.json$/u

export type CrossOsPathIssue = {
  key: string
  path: string
  sourceOs: 'windows' | 'posix'
  reason: string
}

function commandBaseName(command: string): string {
  const trimmed = command.trim().replace(/^["']|["']$/gu, '')
  const last = trimmed.split(/[\\/]/u).pop() ?? ''
  return last.toLowerCase().replace(/\.exe$/u, '')
}

function findHostSpecificMcpPath(
  command: string,
  args: readonly string[],
  targetPlatform?: NodeJS.Platform,
): { sourceOs: 'windows' | 'posix'; path: string } | undefined {
  const checkPosix = targetPlatform === undefined || targetPlatform === 'win32'
  const checkWin = targetPlatform === undefined || targetPlatform !== 'win32'
  const checkValue = (raw: string, isCommand: boolean, allowPosix: boolean) => {
    const value = raw.trim()
    if (!value) return undefined
    if (allowPosix && checkPosix) {
      if (
        POSIX_KNOWN_ROOT_RE.test(value) ||
        (isCommand && POSIX_NESTED_ABS_RE.test(value))
      ) {
        return { sourceOs: 'posix' as const, path: value }
      }
    }
    if (checkWin) {
      if (WINDOWS_DRIVE_ABS_RE.test(value) || WINDOWS_UNC_RE.test(value)) {
        return { sourceOs: 'windows' as const, path: value }
      }
    }
    return undefined
  }
  const cmdHit = checkValue(command, true, true)
  if (cmdHit) return cmdHit
  const skipPosixArgs = POSIX_BRIDGE_COMMANDS.has(commandBaseName(command))
  for (const arg of args) {
    const hit = checkValue(arg, false, !skipPosixArgs)
    if (hit) return hit
  }
  return undefined
}

export function detectCrossOsMcpPath(
  resource: Pick<Resource, 'kind' | 'id' | 'config'>,
  platform: NodeJS.Platform = process.platform,
): CrossOsPathIssue | undefined {
  if (resource.kind !== 'mcp' || !object(resource.config)) return undefined
  const command =
    typeof resource.config.command === 'string'
      ? resource.config.command
      : undefined
  if (!command) return undefined
  const args = Array.isArray(resource.config.args)
    ? resource.config.args.filter(
        (arg): arg is string => typeof arg === 'string',
      )
    : []
  const hit = findHostSpecificMcpPath(command, args, platform)
  if (!hit) return undefined
  const label =
    hit.sourceOs === 'windows' ? 'Windows 绝对路径' : 'macOS/Linux 绝对路径'
  return {
    key: `mcp:${resource.id}`,
    path: hit.path,
    sourceOs: hit.sourceOs,
    reason: `MCP ${resource.id} 包含${label}（${hit.path}），当前系统无法直接执行，已跳过分发；请由用户或 AI 改为跨平台命令名或在本机适配`,
  }
}

function scanServerEntry(
  label: string,
  server: unknown,
  warnings: string[],
): void {
  if (!object(server) || typeof server.command !== 'string') return
  const args = Array.isArray(server.args)
    ? server.args.filter((a): a is string => typeof a === 'string')
    : []
  const hit = findHostSpecificMcpPath(server.command, args)
  if (!hit) return
  warnings.push(
    `${label} 包含单系统绝对路径（${hit.path}），同步到其他操作系统时将被安全跳过；建议改用 PATH 中的跨平台命令名`,
  )
}

function parseJsonObject(
  rawBase64: string,
): Record<string, unknown> | undefined {
  try {
    const text = Buffer.from(rawBase64, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/u, '')
    const parsed = JSON.parse(text) as unknown
    return object(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function scanTreeForHostSpecificMcpPaths(tree: Tree): string[] {
  const warnings: string[] = []
  const paths = Object.keys(tree.files).sort()
  for (const filePath of paths) {
    const raw = tree.files[filePath]
    if (!raw) continue
    if (filePath === 'mcp.json') {
      const parsed = parseJsonObject(raw)
      if (!parsed) continue
      const servers = object(parsed.mcpServers) ? parsed.mcpServers : parsed
      for (const [id, server] of Object.entries(servers)) {
        scanServerEntry(`mcp:${id}`, server, warnings)
      }
      continue
    }
    const perFileMatch = STORE_PER_MCP_RE.exec(filePath)
    if (perFileMatch) {
      const parsed = parseJsonObject(raw)
      if (!parsed) continue
      if (object(parsed.mcpServers)) {
        for (const [id, server] of Object.entries(parsed.mcpServers)) {
          scanServerEntry(`mcp:${id}`, server, warnings)
        }
      } else {
        scanServerEntry(`mcp:${perFileMatch[1]}`, parsed, warnings)
      }
      continue
    }
    const pluginMatch = PLUGIN_MCP_RE.exec(filePath)
    if (pluginMatch) {
      const parsed = parseJsonObject(raw)
      if (!parsed) continue
      const servers = object(parsed.mcpServers) ? parsed.mcpServers : parsed
      for (const [id, server] of Object.entries(servers)) {
        scanServerEntry(`plugin:${pluginMatch[1]}/mcp:${id}`, server, warnings)
      }
    }
  }
  return [...new Set(warnings)]
}
