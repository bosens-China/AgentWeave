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
  'options',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeRootVarsDeep(
  value: unknown,
  fromVars: string[],
  toVar: string,
): unknown {
  if (typeof value === 'string') {
    let result = toPortableEnvSyntax(value)
    for (const variable of fromVars) {
      if (variable && variable !== toVar) {
        result = result.split(variable).join(toVar)
      }
    }
    return result
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeRootVarsDeep(item, fromVars, toVar))
  }
  if (isRecord(value)) {
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      next[key] = normalizeRootVarsDeep(entry, fromVars, toVar)
    }
    return next
  }
  return value
}

export function normalizeCanonicalMcpServer(
  raw: Record<string, unknown>,
  extraRootVars: string[] = [],
  sourcePlatform?: string,
): Record<string, unknown> {
  const vars = [
    '${CLAUDE_PLUGIN_ROOT}',
    '${CURSOR_PLUGIN_ROOT}',
    '${PLUGIN_ROOT}',
    ...extraRootVars,
  ]
  const normalized = normalizeRootVarsDeep(
    raw,
    vars,
    '${PLUGIN_ROOT}',
  ) as Record<string, unknown>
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
      config: normalizeCanonicalMcpServer(value, extraRootVars, sourcePlatform),
    })
  }
  return entries
}
