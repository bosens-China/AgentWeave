import type { StandardMcpServer } from '@agentweave/protocol'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function compactRecord<T extends Record<string, unknown>>(record: T): T {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) out[key] = value
  }
  return out as T
}

function stringMap(
  value: unknown,
  transform: (item: string) => string = (item) => item,
): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (
    !isRecord(value) ||
    Object.values(value).some((entry) => typeof entry !== 'string')
  ) {
    throw new Error('MCP 环境变量和请求头必须是字符串键值对')
  }
  const entries = Object.entries(value)
  if (!entries.length) return undefined
  return Object.fromEntries(
    entries.map(([key, entry]) => [key, transform(entry as string)]),
  )
}

function stringList(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== 'string')
  ) {
    throw new Error(`MCP ${label} 必须是字符串列表`)
  }
  return value.length ? [...value] : undefined
}

/**
 * Normalize platform-specific env references (`${env:VAR}`, `{env:VAR}`)
 * into AgentWeave's neutral `${VAR}` syntax.
 */
export function toPortableEnvSyntax(text: string): string {
  return text.replace(
    /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}|(?<!\$)\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (_, first: string | undefined, second: string | undefined) =>
      `\${${first ?? second}}`,
  )
}

const PLUGIN_PATH_VARS = new Set([
  'PLUGIN_ROOT',
  'CLAUDE_PLUGIN_ROOT',
  'CURSOR_PLUGIN_ROOT',
  'PLUGIN_DATA',
  'CLAUDE_PLUGIN_DATA',
])

export function isPluginPathVariable(name: string): boolean {
  return PLUGIN_PATH_VARS.has(name)
}

/**
 * Normalize an MCP server config into AgentWeave's neutral `StandardMcpServer`
 * schema (stdio / streamable-http / sse with portable `${VAR}` references).
 */
export function normalizeStandardMcpServer(raw: unknown): StandardMcpServer {
  if (!isRecord(raw)) {
    throw new Error('MCP 服务配置必须是 JSON 对象')
  }
  const command =
    typeof raw.command === 'string' && raw.command.trim()
      ? toPortableEnvSyntax(raw.command.trim())
      : undefined
  const rawUrl = raw.url ?? raw.serverUrl ?? raw.httpUrl
  const url =
    typeof rawUrl === 'string' && rawUrl.trim()
      ? toPortableEnvSyntax(rawUrl.trim())
      : undefined

  if ((command === undefined) === (url === undefined)) {
    throw new Error(
      'MCP 需要且只能指定一个启动命令（command）或服务地址（url）',
    )
  }

  const rawType = typeof raw.type === 'string' ? raw.type : undefined
  let type: StandardMcpServer['type']
  if (rawType !== undefined) {
    if (command !== undefined) {
      if (rawType !== 'stdio' && rawType !== 'local') {
        throw new Error(`MCP 传输类型 ${rawType} 与 command 不匹配`)
      }
    } else if (rawType === 'sse') {
      type = 'sse'
    } else if (
      ![
        'http',
        'remote',
        'streamable-http',
        'streamableHttp',
        'streamable_http',
      ].includes(rawType)
    ) {
      throw new Error(`不支持的 MCP 传输类型：${rawType}`)
    }
  }

  const args = stringList(raw.args, 'args')?.map(toPortableEnvSyntax)
  const env = stringMap(raw.env ?? raw.environment, toPortableEnvSyntax)
  const envVars = stringList(raw.envVars ?? raw.env_vars, 'envVars')
  const headers = stringMap(
    raw.headers ?? raw.http_headers,
    toPortableEnvSyntax,
  )
  const envHeaders = stringMap(raw.envHeaders ?? raw.env_http_headers)
  const bearerTokenEnvVar =
    typeof raw.bearerTokenEnvVar === 'string'
      ? raw.bearerTokenEnvVar
      : typeof raw.bearer_token_env_var === 'string'
        ? raw.bearer_token_env_var
        : undefined
  const enabled =
    raw.enabled === false || raw.disabled === true ? false : undefined

  let options: Record<string, Record<string, unknown>> | undefined
  if (isRecord(raw.options)) {
    const cleanOptions: Record<string, Record<string, unknown>> = {}
    for (const [k, v] of Object.entries(raw.options)) {
      if (isRecord(v) && Object.keys(v).length) {
        cleanOptions[k] = v
      }
    }
    if (Object.keys(cleanOptions).length) options = cleanOptions
  }

  const variables = raw.variables !== undefined ? raw.variables : undefined

  return compactRecord({
    command,
    args,
    env,
    envVars,
    url,
    headers,
    envHeaders,
    bearerTokenEnvVar,
    type,
    enabled,
    variables,
    options,
  })
}
