import type { Resource } from '@agentweave/protocol'

export type BuiltinMcpRuleContext = {
  targetId: string
  builtinPlugins: Set<string>
}

export type BuiltinMcpRule = {
  /** 规则唯一标识，便于持续维护与审计 */
  id: string
  /** 归属平台 ID（例如 codex） */
  platform: string
  /** 是否同时屏蔽同步/残留到其他平台上的同签名副本 */
  ignoreAcrossPlatforms?: boolean
  /** 规则说明 */
  reason: string
  match: (resource: Resource, context: BuiltinMcpRuleContext) => boolean
}

/**
 * 集中维护的平台内置 MCP 识别规则清单。
 * 新增平台内置运行时 MCP 时，直接在此数组追加规则即可生效（覆盖本机发现屏蔽与同步保护）。
 */
export const BUILTIN_MCP_RULES: readonly BuiltinMcpRule[] = [
  {
    id: 'codex-computer-use',
    platform: 'codex',
    ignoreAcrossPlatforms: true,
    reason: 'Codex 内置 computer-use 插件提供的本地 MCP 运行时',
    match: (resource, { targetId, builtinPlugins }) => {
      if (targetId === 'codex' && !builtinPlugins.has('computer-use'))
        return false
      const config = resource.config
      return (
        resource.kind === 'mcp' &&
        resource.id === 'computer-use' &&
        config?.command ===
          './Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient' &&
        Array.isArray(config.args) &&
        config.args.length === 1 &&
        config.args[0] === 'mcp'
      )
    },
  },
  {
    id: 'codex-node-repl',
    platform: 'codex',
    ignoreAcrossPlatforms: true,
    reason: 'ChatGPT.app / Codex App 自带的 cua_node 内部运行时 node_repl MCP',
    match: (resource) => {
      if (resource.kind !== 'mcp' || resource.id !== 'node_repl') return false
      const command =
        typeof resource.config?.command === 'string'
          ? resource.config.command.replace(/\\/gu, '/')
          : ''
      return /(?:^|\/)cua_node\/bin\/node_repl(?:\.exe)?$/iu.test(command)
    },
  },
]

export function matchBuiltinMcpRule(
  resource: Resource,
  context: BuiltinMcpRuleContext,
): BuiltinMcpRule | undefined {
  return BUILTIN_MCP_RULES.find(
    (rule) =>
      (rule.ignoreAcrossPlatforms || rule.platform === context.targetId) &&
      rule.match(resource, context),
  )
}
