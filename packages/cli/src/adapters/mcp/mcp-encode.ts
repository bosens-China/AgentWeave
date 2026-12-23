import { isPluginPathVariable, warnPluginData } from '@agentweave/core'
import type { McpTransport, Resource } from '@agentweave/protocol'
import { object } from '../files.js'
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

const PI_MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]+$/u

export function mcpTransport(config: Record<string, unknown>): McpTransport {
  if (config.type === 'sse') return 'sse'
  return config.command !== undefined ? 'stdio' : 'streamable-http'
}

export function encodeServer(
  resource: Resource,
  target: McpTarget,
  previous: unknown = {},
  warnings: string[] = [],
  plugin?: {
    rootVariable?: string
    dataVariable?: string
    disabledField?: 'disabled' | 'enabled'
    detachedOwners?: string[]
  },
): Record<string, unknown> {
  const config = comparableMcpConfig(resource.config)
  const { variant } = target.mcp ?? {}
  if (!variant) throw new Error('缺少目标 MCP 格式')
  const transport = mcpTransport(config)
  const local = transport === 'stdio'
  const codex = variant === 'codex'
  const pi = variant === 'pi'
  const opencode = variant.startsWith('opencode')
  const devin = variant === 'devin'
  const problems = new Set<string>()
  if (pi && !PI_MCP_SERVER_NAME_RE.test(resource.id))
    problems.add(
      `服务名称「${resource.id}」不符合 Pi 规范（仅支持字母、数字、_ 和 -），请改名后再同步`,
    )
  if (!mcpTransports(variant).includes(transport))
    problems.add(
      `该目标无法转换 ${transport === 'sse' ? 'SSE' : transport} 配置`,
    )
  const disabledKey =
    plugin?.disabledField === 'disabled'
      ? 'disabled'
      : plugin?.disabledField === 'enabled'
        ? null
        : [
              'antigravity',
              'cline',
              'kiro',
              'windsurf',
              'opencode-v2',
              'devin',
            ].includes(variant)
          ? 'disabled'
          : null
  const enabledKey =
    plugin?.disabledField === 'enabled'
      ? 'enabled'
      : plugin?.disabledField === 'disabled'
        ? null
        : ['opencode', 'codex', 'pi', 'kimi'].includes(variant)
          ? 'enabled'
          : null
  if (config.enabled === false && !disabledKey && !enabledKey)
    problems.add('字段 enabled：该目标无法表达已禁用的设置')
  const options = object(config.options) ? config.options : {}
  const targetOptions = options[target.id]
  const configOptions = object(targetOptions) ? targetOptions : {}
  const omittedOptions = Object.entries(options)
    .filter(([name]) => name !== target.id)
    .flatMap(([name, fields]) =>
      object(fields)
        ? Object.keys(fields).map((field) => `options.${name}.${field}`)
        : [`options.${name}`],
    )

  if (omittedOptions.length)
    warnings.push(
      `${resource.name} → ${target.name}：跳过来源平台专属字段 ${omittedOptions.join('、')}`,
    )
  const extras = Object.fromEntries(
    Object.entries({
      ...(object(previous) ? previous : {}),
      ...configOptions,
    }).filter(
      ([key]) =>
        !managedFields.has(key) &&
        !((devin || variant === 'kimi') && key === 'transport'),
    ),
  )
  const missing = new Set<string>()
  const checkVariable = (name: string) => {
    if (!Object.hasOwn(process.env, name)) missing.add(name)
  }
  const expand = (value: unknown, field: string) => {
    if (typeof value !== 'string')
      throw new Error('需要一条启动命令或一个服务 URL')
    const src = portableVariable(value)
    return src.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (reference, name) => {
      if (plugin && isPluginPathVariable(name)) {
        if (name === 'PLUGIN_DATA' || name === 'CLAUDE_PLUGIN_DATA') {
          if (plugin.dataVariable) return plugin.dataVariable
          for (const owner of plugin.detachedOwners ?? []) {
            warnPluginData(owner, target.name, warnings)
          }
          return reference
        }
        return plugin.rootVariable ?? reference
      }
      const format = envFormats[devin ? 'windsurf' : variant]
      if (!format) {
        problems.add(`字段 ${field} 无法转换环境变量引用 ${name}`)
        return reference
      }
      checkVariable(name)
      return format(name)
    })
  }
  const encoded = { ...extras }
  if (config.enabled === false) {
    if (disabledKey) encoded[disabledKey] = true
    if (enabledKey) encoded[enabledKey] = false
  }
  if (config.variables !== undefined) {
    encoded.variables = config.variables
  }
  if (local) {
    const args = strings(config.args, 'args')?.map((value, index) =>
      expand(value, `args[${index}]`),
    )
    const vars = strings(config.envVars, 'envVars')
    const env = stringMap(config.env, (value, key) =>
      expand(value, `env.${key}`),
    )
    if (codex) vars?.forEach(checkVariable)
    // Pi 的 StdioTransport 默认继承完整 process.env；写成 "${VAR}" 反而会在变量未设置时被 Pi 强校验拒启
    const mappedVars =
      codex || pi
        ? {}
        : Object.fromEntries(
            (vars ?? []).map((name) => [
              name,
              expand(`\${${name}}`, `envVars.${name}`),
            ]),
          )
    const environment = { ...mappedVars, ...env }
    if (opencode) {
      encoded.type = 'local'
      encoded.command = [expand(config.command, 'command'), ...(args ?? [])]
      if (Object.keys(environment).length) encoded.environment = environment
    } else {
      encoded.command = expand(config.command, 'command')
      if (args) encoded.args = args
      if (Object.keys(environment).length) encoded.env = environment
      if (codex && vars) encoded.env_vars = vars
      if (variant === 'copilot') encoded.type = 'local'
      if (
        ['pi', 'cline'].includes(variant) ||
        (variant === 'claude' && !plugin?.disabledField)
      )
        encoded.type = 'stdio'
    }
  } else {
    const headers = stringMap(config.headers, (value, key) =>
      expand(value, `headers.${key}`),
    )
    const envHeaders = stringMap(config.envHeaders)
    const bearerTokenEnvVar = config.bearerTokenEnvVar
    if (typeof bearerTokenEnvVar === 'string') checkVariable(bearerTokenEnvVar)
    if (codex) Object.values(envHeaders ?? {}).forEach(checkVariable)
    const resolvedHeaders = { ...headers }
    if (codex) {
      if (headers) encoded.http_headers = headers
      if (envHeaders) encoded.env_http_headers = envHeaders
      if (bearerTokenEnvVar) encoded.bearer_token_env_var = bearerTokenEnvVar
    } else {
      for (const [header, name] of Object.entries(envHeaders ?? {})) {
        Object.defineProperty(resolvedHeaders, header, {
          value: expand(`\${${name}}`, `envHeaders.${header}`),
          enumerable: true,
          configurable: true,
        })
      }
      if (bearerTokenEnvVar && variant === 'kimi')
        encoded.bearerTokenEnvVar = bearerTokenEnvVar
      else if (bearerTokenEnvVar)
        resolvedHeaders.Authorization = expand(
          `Bearer \${${bearerTokenEnvVar}}`,
          'bearerTokenEnvVar',
        )
      if (Object.keys(resolvedHeaders).length) encoded.headers = resolvedHeaders
    }
    if (variant === 'antigravity' || variant === 'windsurf')
      encoded.serverUrl = expand(config.url, 'url')
    else if (variant === 'qwen' && transport === 'streamable-http')
      encoded.httpUrl = expand(config.url, 'url')
    else encoded.url = expand(config.url, 'url')
    if (opencode) encoded.type = 'remote'
    if (variant === 'cline')
      encoded.type = transport === 'sse' ? 'sse' : 'streamableHttp'
    if ((devin || variant === 'kimi') && transport === 'sse')
      encoded.transport = 'sse'
    else if (
      ['claude', 'copilot', 'pi'].includes(variant) ||
      (transport === 'sse' && variant !== 'qwen')
    )
      encoded.type = transport === 'streamable-http' ? 'http' : transport
  }
  if (variant === 'copilot' && encoded.tools === undefined)
    encoded.tools = ['*']
  if (missing.size)
    warnings.push(
      `${resource.name} → ${target.name}：当前 AgentWeave 进程缺少环境变量 ${[...missing].sort().join('、')}。请在目标启动环境中确认；尚未测试连接。`,
    )
  if (problems.size) throw new Error([...problems].join('；'))
  return encoded
}
