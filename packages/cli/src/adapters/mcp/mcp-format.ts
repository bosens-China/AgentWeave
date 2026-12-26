import { isPluginPathVariable } from '@agentweave/core'
import { MCP_PROTOCOL_BASELINE, type McpTransport } from '@agentweave/protocol'
import { object } from '../files.js'

export type McpTarget = { id: string; name: string; mcp?: { variant: string } }

export { encodeServer, mcpTransport } from './mcp-encode.js'
export { MCP_PROTOCOL_BASELINE }

export function mcpTransports(variant: string): McpTransport[] {
  const transports: McpTransport[] = ['stdio', 'streamable-http']
  if (
    [
      'claude',
      'standard',
      'cursor',
      'copilot',
      'kimi',
      'qwen',
      'cline',
      'windsurf',
      'devin',
    ].includes(variant)
  )
    transports.push('sse')
  return transports
}

export const managedFields = new Set([
  'type',
  'command',
  'args',
  'env',
  'environment',
  'env_vars',
  'envVars',
  'url',
  'serverUrl',
  'httpUrl',
  'headers',
  'http_headers',
  'env_http_headers',
  'envHeaders',
  'bearer_token_env_var',
  'bearerTokenEnvVar',
  'enabled',
  'disabled',
  'variables',
])

export const envFormats: Record<string, (name: string) => string> = {
  antigravity: (name) => `\${${name}}`,
  opencode: (name) => `{env:${name}}`,
  'opencode-v2': (name) => `{env:${name}}`,
  pi: (name) => `\${${name}}`,
  qwen: (name) => `\${${name}}`,
  cursor: (name) => `\${env:${name}}`,
  cline: (name) => `\${env:${name}}`,
  windsurf: (name) => `\${env:${name}}`,
  claude: (name) => `\${${name}}`,
  standard: (name) => `\${${name}}`,
  copilot: (name) => `\${${name}}`,
  kiro: (name) => `\${${name}}`,
}

export function portableVariable(text: string) {
  return text.replace(
    /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}|(?<!\$)\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (_, first, second) => `\${${first ?? second}}`,
  )
}

export function stringMap(
  data: unknown,
  transform: (value: string, key: string) => string = (value) => value,
): Record<string, string> | undefined {
  if (data === undefined) return undefined
  if (
    !object(data) ||
    Object.values(data).some((value) => typeof value !== 'string')
  ) {
    throw new Error('环境变量和请求头应为字符串键值对')
  }
  const entries = Object.entries(data)
  return entries.length
    ? Object.fromEntries(
        entries.map(([key, value]) => [key, transform(value as string, key)]),
      )
    : undefined
}

export function strings(data: unknown, name: string): string[] | undefined {
  if (data === undefined) return undefined
  if (!Array.isArray(data) || data.some((value) => typeof value !== 'string'))
    throw new Error(`${name} 应为字符串列表`)
  return data.length ? data : undefined
}

function compact(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  )
}

export function normalizeMcpConfig(config: unknown) {
  if (!object(config)) throw new Error('MCP 缺少连接配置')
  const { command, url } = config
  let { type, options } = config
  // Earlier imports stored Kimi's native transport in its platform options.
  if (
    object(options) &&
    object(options['kimi-code']) &&
    Object.hasOwn(options['kimi-code'], 'transport')
  ) {
    const { transport, ...remaining } = options['kimi-code']
    if (
      !['sse', 'stdio', 'http', 'streamable-http'].some(
        (value) => value === transport,
      )
    )
      throw new Error('无法转换 options.kimi-code.transport')
    if (type !== undefined && (type === 'sse') !== (transport === 'sse'))
      throw new Error('type 与 options.kimi-code.transport 冲突')
    type ??= transport
    const rest = { ...options }
    if (Object.keys(remaining).length) rest['kimi-code'] = remaining
    else delete rest['kimi-code']
    options = Object.keys(rest).length ? rest : undefined
  }
  if ((command === undefined) === (url === undefined))
    throw new Error('MCP 需要且只能指定一个启动命令或服务 URL')
  if (command !== undefined && (typeof command !== 'string' || !command.trim()))
    throw new Error('MCP 启动命令必须是非空字符串')
  if (url !== undefined) {
    if (typeof url !== 'string') throw new Error('MCP 服务 URL 必须是文本')
    const address = portableVariable(url).trim()
    const variable = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/g
    const expanded = address
      .replace(/^\$\{[A-Za-z_][A-Za-z0-9_]*\}/, 'https://example.invalid')
      .replace(variable, 'example')
    if (!/^https?:\/\//i.test(expanded) || !URL.canParse(expanded))
      throw new Error('MCP 服务 URL 必须是有效的 HTTP(S) 地址或环境变量引用')
  }
  if (
    type !== undefined &&
    !(command !== undefined
      ? type === 'stdio'
      : type === 'http' || type === 'streamable-http' || type === 'sse')
  )
    throw new Error('MCP 传输类型与启动命令或服务 URL 不匹配')
  const args = strings(config.args, 'args')
  const envVars = strings(config.envVars, 'envVars')
  const env = stringMap(config.env)
  const headers = stringMap(config.headers)
  const envHeaders = stringMap(config.envHeaders)
  if (
    command !== undefined
      ? headers || envHeaders || config.bearerTokenEnvVar !== undefined
      : args || env || envVars
  )
    throw new Error('MCP 的命令参数、环境变量或请求头与连接方式不匹配')
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean')
    throw new Error('MCP 的 enabled 必须是布尔值')
  if (
    config.bearerTokenEnvVar !== undefined &&
    typeof config.bearerTokenEnvVar !== 'string'
  )
    throw new Error('MCP 的 Bearer Token 环境变量必须是字符串')
  const referenceName = /^[A-Za-z_][A-Za-z0-9_]*$/u
  if (envVars?.some((name) => !referenceName.test(name)))
    throw new Error('envVars 包含无效的环境变量名称')
  for (const [header, name] of Object.entries(envHeaders ?? {})) {
    if (!referenceName.test(name))
      throw new Error(`envHeaders.${header} 必须指定环境变量名称`)
  }
  if (
    typeof config.bearerTokenEnvVar === 'string' &&
    !referenceName.test(config.bearerTokenEnvVar)
  )
    throw new Error('bearerTokenEnvVar 必须指定环境变量名称')
  return compact({
    ...config,
    options,
    type: type === 'sse' ? type : undefined,
    enabled: config.enabled === false ? false : undefined,
    args,
    envVars,
    env,
    headers,
    envHeaders,
  })
}

export function comparableMcpConfig(config: unknown) {
  const normalized = normalizeMcpConfig(config)
  const variable = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u
  if (normalized.command !== undefined) {
    const forwarded = new Set(strings(normalized.envVars, 'envVars'))
    const env = stringMap(normalized.env, portableVariable)
    for (const [name, value] of Object.entries(env ?? {})) {
      if (isPluginPathVariable(name) || variable.exec(value)?.[1] !== name)
        continue
      forwarded.add(name)
      delete env?.[name]
    }
    return compact({
      ...normalized,
      env: stringMap(env),
      envVars: forwarded.size ? [...forwarded].sort() : undefined,
    })
  }

  const headers = stringMap(normalized.headers, portableVariable)
  const envHeaders = new Map(
    Object.entries(stringMap(normalized.envHeaders) ?? {}),
  )
  let bearerTokenEnvVar = normalized.bearerTokenEnvVar
  for (const [header, value] of Object.entries(headers ?? {})) {
    const token =
      header === 'Authorization' &&
      /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(value)?.[1]
    if (
      token &&
      !envHeaders.has(header) &&
      (bearerTokenEnvVar === undefined || bearerTokenEnvVar === token)
    ) {
      bearerTokenEnvVar = token
    } else {
      const name = variable.exec(value)?.[1]
      if (!name || (envHeaders.has(header) && envHeaders.get(header) !== name))
        continue
      envHeaders.set(header, name)
    }
    delete headers?.[header]
  }
  return compact({
    ...normalized,
    headers: stringMap(headers),
    envHeaders: stringMap(Object.fromEntries(envHeaders)),
    bearerTokenEnvVar,
  })
}

export function decodeServer(raw: unknown, target: McpTarget) {
  if (!object(raw)) throw new Error('需要对象格式的 MCP 配置')
  const { variant } = target.mcp ?? {}
  if (!variant) throw new Error('缺少目标 MCP 格式')
  const opencode = variant.startsWith('opencode')
  const command =
    opencode && Array.isArray(raw.command) ? raw.command[0] : raw.command
  const commandArgs =
    opencode && Array.isArray(raw.command) ? raw.command.slice(1) : raw.args
  const url = raw.url ?? raw.serverUrl ?? raw.httpUrl
  if (
    (raw.command !== undefined &&
      (typeof command !== 'string' || !command.trim())) ||
    [raw.url, raw.serverUrl, raw.httpUrl].some(
      (value) =>
        value !== undefined && (typeof value !== 'string' || !value.trim()),
    ) ||
    (command === undefined) === (url === undefined)
  ) {
    throw new Error('需要一条启动命令或一个服务 URL')
  }
  if (
    [raw.enabled, raw.disabled].some(
      (value) => value !== undefined && typeof value !== 'boolean',
    )
  )
    throw new Error('MCP 的 enabled 或 disabled 必须是布尔值')
  const nativeType =
    (['devin', 'kimi'].includes(variant) ? raw.transport : undefined) ??
    raw.type
  const nativeTypes = command
    ? ['stdio', 'local']
    : [
        'sse',
        'http',
        'remote',
        'streamable-http',
        'streamableHttp',
        'streamable_http',
      ]
  if (
    nativeType !== undefined &&
    (typeof nativeType !== 'string' || !nativeTypes.includes(nativeType))
  )
    throw new Error('无法转换该 MCP 传输类型')
  const type =
    nativeType === 'sse' ||
    (variant === 'qwen' && nativeType === undefined && raw.url)
      ? 'sse'
      : undefined
  const decodeText = (value: string, field: string) => {
    if (
      variant === 'cursor' &&
      /\$\{(?:userHome|workspaceFolder|workspaceFolderBasename|pathSeparator|\/)\}/u.test(
        value,
      )
    )
      throw new Error(
        `字段 ${field} 使用 Cursor 专属路径变量，无法转换，保留原配置`,
      )
    return portableVariable(value)
  }
  const args = strings(commandArgs, 'args')?.map((value, index) =>
    decodeText(value, `args[${index}]`),
  )
  const env = stringMap(raw.env ?? raw.environment, (value, key) =>
    decodeText(value, `env.${key}`),
  )
  const envVars = strings(raw.envVars ?? raw.env_vars, 'envVars')
  const headers = stringMap(raw.headers ?? raw.http_headers, (value, key) =>
    decodeText(value, `headers.${key}`),
  )
  const envHeaders = stringMap(raw.envHeaders ?? raw.env_http_headers)
  const bearerTokenEnvVar = raw.bearer_token_env_var ?? raw.bearerTokenEnvVar
  const enabled =
    raw.enabled === false || raw.disabled === true ? false : undefined
  const variables = raw.variables !== undefined ? raw.variables : undefined
  const treatOptionsAsPortable = !target.id || variant === 'portable'
  const preservedOptions: Record<string, Record<string, unknown>> = {}
  if (treatOptionsAsPortable && object(raw.options)) {
    for (const [platform, settings] of Object.entries(raw.options)) {
      if (object(settings) && Object.keys(settings).length) {
        preservedOptions[platform] = settings
      }
    }
  }
  const extraOptions = Object.fromEntries(
    Object.entries(raw).filter(
      ([name, value]) =>
        !managedFields.has(name) &&
        !(treatOptionsAsPortable && name === 'options') &&
        !(['devin', 'kimi'].includes(variant) && name === 'transport') &&
        !(
          variant === 'copilot' &&
          name === 'tools' &&
          Array.isArray(value) &&
          value.length === 1 &&
          value[0] === '*'
        ),
    ),
  )
  if (target.id && Object.keys(extraOptions).length) {
    preservedOptions[target.id] = {
      ...(preservedOptions[target.id] ?? {}),
      ...extraOptions,
    }
  }
  return normalizeMcpConfig({
    command:
      typeof command === 'string' && command
        ? decodeText(command, 'command')
        : undefined,
    args,
    env,
    envVars,
    url: typeof url === 'string' && url ? decodeText(url, 'url') : undefined,
    headers,
    envHeaders,
    bearerTokenEnvVar,
    type,
    enabled,
    variables,
    options: Object.keys(preservedOptions).length
      ? preservedOptions
      : undefined,
  })
}
