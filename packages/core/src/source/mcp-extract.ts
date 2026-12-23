import { toPortableEnvSyntax } from '../mcp.js'
import type { PluginMcpEntry } from '../types.js'

const KNOWN_MCP_KEYS = new Set([
  'command',
  'args',
  'env',
  'environment',
  'envVars',
  'env_vars',
  'url',
  'serverUrl',
  'httpUrl',
  'headers',
  'http_headers',
  'envHeaders',
  'env_http_headers',
  'bearerTokenEnvVar',
  'bearer_token_env_var',
  'type',
  'enabled',
  'disabled',
  'variables',
  'options',
])

const DATA_VARS = ['${CLAUDE_PLUGIN_DATA}', '${PLUGIN_DATA}']

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizePluginVarsDeep(
  value: unknown,
  fromRootVars: string[],
  fromDataVars: string[],
): unknown {
  if (typeof value === 'string') {
    let result = toPortableEnvSyntax(value)
    for (const variable of fromRootVars) {
      if (variable && variable !== '${PLUGIN_ROOT}') {
        result = result.split(variable).join('${PLUGIN_ROOT}')
      }
    }
    for (const variable of fromDataVars) {
      if (variable && variable !== '${PLUGIN_DATA}') {
        result = result.split(variable).join('${PLUGIN_DATA}')
      }
    }
    return result
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      normalizePluginVarsDeep(item, fromRootVars, fromDataVars),
    )
  }
  if (isRecord(value)) {
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      next[key] = normalizePluginVarsDeep(entry, fromRootVars, fromDataVars)
    }
    return next
  }
  return value
}

export function normalizeCanonicalMcpServer(
  raw: Record<string, unknown>,
  extraRootVars: string[] = [],
  sourcePlatform?: string,
  extraDataVars: string[] = [],
): Record<string, unknown> {
  const rootVars = [
    '${CLAUDE_PLUGIN_ROOT}',
    '${CURSOR_PLUGIN_ROOT}',
    '${PLUGIN_ROOT}',
    ...extraRootVars,
  ]
  const dataVars = [...DATA_VARS, ...extraDataVars]
  const normalized = normalizePluginVarsDeep(raw, rootVars, dataVars) as Record<
    string,
    unknown
  >
  const out: Record<string, unknown> = {}
  const platformExtras: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(normalized)) {
    if (key === 'serverUrl' && typeof value === 'string') {
      if (typeof normalized.url !== 'string') out.url = value
      continue
    }
    if (key === 'disabled' && value === true) {
      if (normalized.enabled === undefined) out.enabled = false
      continue
    }
    if (
      sourcePlatform &&
      sourcePlatform !== 'portable' &&
      sourcePlatform !== 'standard' &&
      !KNOWN_MCP_KEYS.has(key)
    ) {
      platformExtras[key] = value
      continue
    }
    out[key] = value
  }

  if (Object.keys(platformExtras).length && sourcePlatform) {
    const existingOptions = isRecord(out.options) ? out.options : {}
    const existingTarget = isRecord(existingOptions[sourcePlatform])
      ? existingOptions[sourcePlatform]
      : {}
    out.options = {
      ...existingOptions,
      [sourcePlatform]: { ...existingTarget, ...platformExtras },
    }
  }
  return out
}

export function readMcpEntriesFromDoc(
  doc: Record<string, unknown> | null,
  extraRootVars: string[] = [],
  sourcePlatform?: string,
  extraDataVars: string[] = [],
): PluginMcpEntry[] {
  if (!doc) return []
  const rawServers = isRecord(doc.mcpServers)
    ? doc.mcpServers
    : isRecord(doc.mcp_servers)
      ? doc.mcp_servers
      : doc
  const entries: PluginMcpEntry[] = []
  for (const [id, value] of Object.entries(rawServers)) {
    if (id === '$schema' || !isRecord(value)) continue
    entries.push({
      id,
      config: normalizeCanonicalMcpServer(
        value,
        extraRootVars,
        sourcePlatform,
        extraDataVars,
      ),
    })
  }
  return entries
}
