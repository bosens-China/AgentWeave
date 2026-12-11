import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import type { ResourceKind } from '@agentweave/protocol'
import { posix } from 'node:path'
import type { LoadedExternalAdapter } from '../../adapters/external/external.js'
import type { GithubSnapshot } from './github.js'

export function selectedScope(
  snapshot: GithubSnapshot,
  externalAdapters: LoadedExternalAdapter[] = [],
): {
  directory: string
  name: string
  only?: ResourceKind
  exact?: string
} {
  if (snapshot.mode !== 'blob')
    return {
      directory: snapshot.path,
      name: posix.basename(snapshot.path || snapshot.repo),
    }
  let directory = posix.dirname(snapshot.path)
  const name = posix.basename(snapshot.path)
  let only: ResourceKind | undefined
  let exact

  const externalInstructionNames = new Set(
    externalAdapters.flatMap(({ config }) => {
      if (!config.instructions) return []
      const list = Array.isArray(config.instructions)
        ? config.instructions
        : [config.instructions]
      return list.map((p) => posix.basename(p.replace(/\\/g, '/')))
    }),
  )
  const externalMcpNames = new Set(
    externalAdapters
      .filter(({ config }) => Boolean(config.mcp))
      .map(({ config }) =>
        posix.basename(config.mcp!.path.replace(/\\/g, '/')),
      ),
  )
  const matchedExternalManifest = externalAdapters
    .map(({ config }) => config.pluginSpec?.manifestPath)
    .filter((p): p is string => Boolean(p))
    .find(
      (manifestRel) =>
        snapshot.path === manifestRel ||
        snapshot.path.endsWith(`/${manifestRel}`),
    )

  if (name === 'SKILL.md') only = 'skill'
  else if (matchedExternalManifest) {
    only = 'plugin'
    directory =
      snapshot.path === matchedExternalManifest
        ? ''
        : snapshot.path.slice(0, -`/${matchedExternalManifest}`.length)
  } else if (name === 'plugin.json') {
    only = 'plugin'
    if (
      [
        '.codex-plugin',
        '.claude-plugin',
        '.cursor-plugin',
        '.antigravity-plugin',
        '.gemini-plugin',
      ].includes(posix.basename(directory))
    )
      directory = posix.dirname(directory)
  } else if (
    name === 'package.json' &&
    (PLATFORM_ADAPTERS.some((adapter) =>
      Boolean(adapter.manage?.discoverRemote),
    ) ||
      externalAdapters.some(({ pluginDriver }) =>
        Boolean(pluginDriver?.discoverPlugin),
      ))
  ) {
    only = 'plugin'
  } else if (
    ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].includes(name) ||
    externalInstructionNames.has(name)
  ) {
    only = 'instructions'
    exact = snapshot.path
  } else if (
    ['mcp.json', '.mcp.json'].includes(name) ||
    externalMcpNames.has(name)
  ) {
    only = 'mcp'
    exact = snapshot.path
  } else
    throw new Error('此 GitHub 文件不是受支持的 Skill、插件、MCP 或全局指令')
  if (directory === '.') directory = ''
  return {
    directory,
    name: posix.basename(directory || snapshot.repo),
    only,
    exact,
  }
}
