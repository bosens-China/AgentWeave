import type { ExternalMcpVariant } from '@agentweave/protocol'
import {
  isPluginPathVariable,
  normalizeStandardMcpServer,
  toPortableEnvSyntax,
} from './mcp.js'

const PI_MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]+$/u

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

function formatEnvSyntax(text: string, variant: ExternalMcpVariant): string {
  const portable = toPortableEnvSyntax(text)
  if (variant === 'cursor') {
    return portable.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_, name: string) =>
        isPluginPathVariable(name) ? `\${${name}}` : `\${env:${name}}`,
    )
  }
  if (variant === 'opencode') {
    return portable.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_, name: string) =>
        isPluginPathVariable(name) ? `\${${name}}` : `{env:${name}}`,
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

  if (variant === 'pi' && !PI_MCP_SERVER_NAME_RE.test(id)) {
    throw new Error(
      `MCP「${id}」的服务名称不符合 Pi 规范（仅支持字母、数字、_ 和 -）`,
    )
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
      const formatted = convertText(v)
      // Pi 的 StdioTransport 默认全量继承 process.env；同名透传 ${KEY} 在变量未设置时会触发 Pi 拒启
      if (
        variant === 'pi' &&
        !normalized.url &&
        !isPluginPathVariable(k) &&
        formatted === `\${${k}}`
      ) {
        continue
      }
      out[k] = formatted
    }
    if (variant !== 'pi') {
      for (const envName of normalized.envVars ?? []) {
        if (!Object.hasOwn(out, envName)) {
          out[envName] = convertText(`\${${envName}}`)
        }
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
