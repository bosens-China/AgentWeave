import type { McpTransport, Resource } from '@agentweave/protocol'
import { object } from './files.js'
import {
  comparableMcpConfig,
  envFormats,
  managedFields,
  mcpTransports,
  portableVariable,
  stringMap,
  strings,
  type McpTarget,
} from './mcp-format.js'

export function mcpTransport(config: Record<string, unknown>): McpTransport {
  if (config.type === 'sse') return 'sse'
  return config.command !== undefined ? 'stdio' : 'streamable-http'
}

export function encodeServer(
  resource: Resource,
  target: McpTarget,
  previous: unknown = {},
  warnings: string[] = [],
): Record<string, unknown> {
  const config = comparableMcpConfig(resource.config)
  const { variant } = target.mcp ?? {}
  if (!variant) throw new Error('缺少目标 MCP 格式')
  const transport = mcpTransport(config)
  const local = transport === 'stdio'
  const codex = variant === 'codex'
  const opencode = variant.startsWith('opencode')
  const devin = variant === 'devin'
  if (!mcpTransports(variant).includes(transport))
    throw new Error(
      `该目标无法转换 ${transport === 'sse' ? 'SSE' : transport} 配置`,
    )
  const disabledKey = [
    'cline',
    'kiro',
    'windsurf',
    'opencode-v2',
    'devin',
  ].includes(variant)
    ? 'disabled'
    : null
  const enabledKey = ['opencode', 'codex', 'pi'].includes(variant)
    ? 'enabled'
    : null
  if (config.enabled === false && !disabledKey && !enabledKey)
    throw new Error('该目标无法表达已禁用的设置')
  const options = object(config.options) ? config.options : {}
  const targetOptions = options[target.id]
  const configOptions = object(targetOptions) ? targetOptions : {}
  const omittedOptions = Object.keys(options).filter(
    (name) => name !== target.id,
  )
  if (omittedOptions.length)
    warnings.push(
      `${resource.name} 包含仅适用于 ${omittedOptions.join('、')} 的设置，当前目标使用通用连接配置`,
    )
  const extras = Object.fromEntries(
    Object.entries({
      ...(object(previous) ? previous : {}),
      ...configOptions,
    }).filter(
      ([key]) => !managedFields.has(key) && !(devin && key === 'transport'),
    ),
  )
  const expand = (value: unknown) => {
    if (typeof value !== 'string')
      throw new Error('需要一条启动命令或一个服务 URL')
    const src = portableVariable(value)
    return src.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
      const format = envFormats[devin ? 'windsurf' : variant]
      if (!format) throw new Error('该目标无法表达连接配置中的环境变量引用')
      return format(name)
    })
  }
  const encoded = { ...extras }
  if (config.enabled === false) {
    if (disabledKey) encoded[disabledKey] = true
    if (enabledKey) encoded[enabledKey] = false
  }
  if (local) {
    const args = strings(config.args, 'args')?.map(expand)
    const vars = strings(config.envVars, 'envVars')
    const env = stringMap(config.env, expand)
    const mappedVars = codex
      ? {}
      : Object.fromEntries(
          (vars ?? []).map((name) => [name, expand(`\${${name}}`)]),
        )
    const environment = { ...mappedVars, ...env }
    if (opencode) {
      encoded.type = 'local'
      encoded.command = [expand(config.command), ...(args ?? [])]
      if (Object.keys(environment).length) encoded.environment = environment
    } else {
      encoded.command = expand(config.command)
      if (args) encoded.args = args
      if (Object.keys(environment).length) encoded.env = environment
      if (codex && vars) encoded.env_vars = vars
      if (variant === 'copilot') encoded.type = 'local'
      if (['claude', 'pi', 'kimi', 'cline'].includes(variant))
        encoded.type = 'stdio'
    }
  } else {
    const headers = stringMap(config.headers, expand)
    const envHeaders = stringMap(config.envHeaders)
    const bearerTokenEnvVar = config.bearerTokenEnvVar
    const resolvedHeaders = { ...headers }
    if (codex) {
      if (headers) encoded.http_headers = headers
      if (envHeaders) encoded.env_http_headers = envHeaders
      if (bearerTokenEnvVar) encoded.bearer_token_env_var = bearerTokenEnvVar
    } else {
      for (const [header, name] of Object.entries(envHeaders ?? {})) {
        Object.defineProperty(resolvedHeaders, header, {
          value: expand(`\${${name}}`),
          enumerable: true,
          configurable: true,
        })
      }
      if (bearerTokenEnvVar)
        resolvedHeaders.Authorization = expand(
          `Bearer \${${bearerTokenEnvVar}}`,
        )
      if (Object.keys(resolvedHeaders).length) encoded.headers = resolvedHeaders
    }
    if (variant === 'antigravity' || variant === 'windsurf')
      encoded.serverUrl = expand(config.url)
    else if (variant === 'qwen' && transport === 'streamable-http')
      encoded.httpUrl = expand(config.url)
    else encoded.url = expand(config.url)
    if (opencode) encoded.type = 'remote'
    if (variant === 'cline')
      encoded.type = transport === 'sse' ? 'sse' : 'streamableHttp'
    if (devin && transport === 'sse') encoded.transport = 'sse'
    else if (
      ['claude', 'copilot', 'pi', 'kimi'].includes(variant) ||
      (transport === 'sse' && variant !== 'qwen')
    )
      encoded.type = transport === 'streamable-http' ? 'http' : transport
  }
  if (variant === 'copilot' && encoded.tools === undefined)
    encoded.tools = ['*']
  return encoded
}
