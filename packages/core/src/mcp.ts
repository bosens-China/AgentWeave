import type {
  ExternalMcpVariant,
  StandardMcpServer,
} from '@agentweave/protocol'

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

function formatEnvSyntax(text: string, variant: ExternalMcpVariant): string {
  const portable = toPortableEnvSyntax(text)
  if (variant === 'cursor') {
    return portable.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_, name: string) =>
        PLUGIN_PATH_VARS.has(name) ? `\${${name}}` : `\${env:${name}}`,
    )
  }
  if (variant === 'opencode') {
    return portable.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_, name: string) =>
        PLUGIN_PATH_VARS.has(name) ? `\${${name}}` : `{env:${name}}`,
    )
  }
  return portable
}

function replacePluginVarsDeep(
  value: unknown,
  rootVar?: string,
  dataVar?: string,
): unknown {
  if (!rootVar && !dataVar) return value
  if (typeof value === 'string') {
    let next = value
    if (rootVar) {
      next = next
        .replaceAll('${PLUGIN_ROOT}', rootVar)
        .replaceAll('${CLAUDE_PLUGIN_ROOT}', rootVar)
        .replaceAll('${CURSOR_PLUGIN_ROOT}', rootVar)
    }
    if (dataVar) {
      next = next
        .replaceAll('${PLUGIN_DATA}', dataVar)
        .replaceAll('${CLAUDE_PLUGIN_DATA}', dataVar)
    }
    return next
  }
  if (Array.isArray(value)) {
    return value.map((item) => replacePluginVarsDeep(item, rootVar, dataVar))
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      out[key] = replacePluginVarsDeep(entry, rootVar, dataVar)
    }
    return out
  }
  return value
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

export type EncodeMcpVariantOptions = {
  rootVariable?: string
  dataVariable?: string
  portableMcpTypes?: boolean
  targetId?: string
}

/**
 * Encode a neutral `StandardMcpServer` (or raw plugin MCP config) into a
 * target platform's native JSON representation.
 */
export function encodeStandardMcpForVariant(
  id: string,
  rawConfig: Record<string, unknown>,
  variant: ExternalMcpVariant,
  options?: EncodeMcpVariantOptions,
): Record<string, unknown> {
  const rewritten = replacePluginVarsDeep(
    rawConfig,
    options?.rootVariable,
    options?.dataVariable,
  ) as Record<string, unknown>
  const normalized = normalizeStandardMcpServer(rewritten)
  const targetExtras =
    options?.targetId && normalized.options?.[options.targetId]
      ? normalized.options[options.targetId]
      : undefined
  const variablesField =
    normalized.variables !== undefined
      ? { variables: normalized.variables }
      : undefined
  const convertText = (value: string) => formatEnvSyntax(value, variant)

  if (options?.portableMcpTypes) {
    if (normalized.type === 'sse') {
      throw new Error(`MCP「${id}」使用 SSE，便携插件格式无法表达 SSE`)
    }
    const base = { ...rewritten }
    delete base.options
    return compactRecord({
      ...base,
      ...(targetExtras ?? {}),
      type: normalized.url ? 'streamable-http' : 'stdio',
    })
  }

  if (variant === 'antigravity') {
    if (normalized.type === 'sse') {
      throw new Error(`MCP「${id}」使用 SSE，Antigravity 不支持 SSE 传输`)
    }
    if (normalized.url) {
      return compactRecord({
        ...(targetExtras ?? {}),
        serverUrl: convertText(normalized.url),
        headers: normalized.headers
          ? Object.fromEntries(
              Object.entries(normalized.headers).map(([k, v]) => [
                k,
                convertText(v),
              ]),
            )
          : undefined,
        ...(normalized.enabled === false && { disabled: true }),
        ...variablesField,
      })
    }
    return compactRecord({
      ...(targetExtras ?? {}),
      command: normalized.command ? convertText(normalized.command) : undefined,
      args: normalized.args?.map(convertText),
      env: normalized.env
        ? Object.fromEntries(
            Object.entries(normalized.env).map(([k, v]) => [k, convertText(v)]),
          )
        : undefined,
      ...(normalized.enabled === false && { disabled: true }),
      ...variablesField,
    })
  }

  if (variant === 'opencode') {
    if (normalized.type === 'sse') {
      throw new Error(`MCP「${id}」使用 SSE，OpenCode 不支持 SSE 传输`)
    }
    if (normalized.url) {
      return compactRecord({
        ...(targetExtras ?? {}),
        type: 'remote',
        url: convertText(normalized.url),
        headers: normalized.headers
          ? Object.fromEntries(
              Object.entries(normalized.headers).map(([k, v]) => [
                k,
                convertText(v),
              ]),
            )
          : undefined,
        ...(normalized.enabled === false && { enabled: false }),
        ...variablesField,
      })
    }
    return compactRecord({
      ...(targetExtras ?? {}),
      type: 'local',
      command: [
        convertText(normalized.command!),
        ...(normalized.args?.map(convertText) ?? []),
      ],
      environment: normalized.env
        ? Object.fromEntries(
            Object.entries(normalized.env).map(([k, v]) => [k, convertText(v)]),
          )
        : undefined,
      ...(normalized.enabled === false && { enabled: false }),
      ...variablesField,
    })
  }

  if (variant === 'pi' && normalized.type === 'sse') {
    throw new Error(`MCP「${id}」使用 SSE，Pi 不支持 SSE 传输`)
  }

  // Standard / Claude / Cursor / Codex / Pi JSON variants
  const headers: Record<string, string> | undefined = (() => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(normalized.headers ?? {})) {
      out[k] = convertText(v)
    }
    for (const [k, envName] of Object.entries(normalized.envHeaders ?? {})) {
      if (!Object.hasOwn(out, k)) {
        out[k] = convertText(`\${${envName}}`)
      }
    }
    if (normalized.bearerTokenEnvVar && !Object.hasOwn(out, 'Authorization')) {
      out.Authorization = `Bearer ${convertText(`\${${normalized.bearerTokenEnvVar}}`)}`
    }
    return Object.keys(out).length ? out : undefined
  })()

  const env: Record<string, string> | undefined = (() => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(normalized.env ?? {})) {
      out[k] = convertText(v)
    }
    for (const envName of normalized.envVars ?? []) {
      if (!Object.hasOwn(out, envName)) {
        out[envName] = convertText(`\${${envName}}`)
      }
    }
    return Object.keys(out).length ? out : undefined
  })()

  const disabledField =
    normalized.enabled === false
      ? variant === 'pi'
        ? { enabled: false }
        : { disabled: true }
      : undefined

  if (normalized.url) {
    return compactRecord({
      ...(targetExtras ?? {}),
      ...(normalized.type === 'sse'
        ? { type: 'sse' }
        : variant === 'claude' || variant === 'pi'
          ? { type: 'http' }
          : undefined),
      url: convertText(normalized.url),
      headers,
      ...disabledField,
      ...variablesField,
    })
  }

  return compactRecord({
    ...(targetExtras ?? {}),
    ...(variant === 'pi' && { type: 'stdio' }),
    command: convertText(normalized.command!),
    args: normalized.args?.map(convertText),
    env,
    ...disabledField,
    ...variablesField,
  })
}
