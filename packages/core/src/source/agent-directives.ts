import type { PluginAgentEntry } from '../types.js'
import { parseDocument } from 'yaml'

type ParsedAgentFrontmatter = {
  fields: Record<string, string | string[]>
  body: string
  hasFrontmatter: boolean
  unsupported?: boolean
}

export const MODEL_TIER_MAP: Record<
  string,
  'inherit' | 'fast' | 'balanced' | 'powerful'
> = {
  inherit: 'inherit',
  fast: 'fast',
  haiku: 'fast',
  flash_lite: 'fast',
  balanced: 'balanced',
  sonnet: 'balanced',
  flash: 'balanced',
  powerful: 'powerful',
  opus: 'powerful',
  pro: 'powerful',
}

const CLAUDE_MODEL_FOR_TIER: Record<
  'inherit' | 'fast' | 'balanced' | 'powerful',
  string
> = {
  inherit: 'inherit',
  fast: 'haiku',
  balanced: 'sonnet',
  powerful: 'opus',
}

const ANTIGRAVITY_MODEL_FOR_TIER: Record<
  'inherit' | 'fast' | 'balanced' | 'powerful',
  string
> = {
  inherit: 'inherit',
  fast: 'flash_lite',
  balanced: 'flash',
  powerful: 'pro',
}

const ANTIGRAVITY_ONLY_KEYS = new Set([
  'mainAgent',
  'subagent',
  'commandExecutionPolicy',
  'inheritMcp',
  'inheritCustomizations',
])

const CLAUDE_ONLY_KEYS = new Set([
  'disallowedTools',
  'permissionMode',
  'maxTurns',
  'initialPrompt',
  'memory',
  'effort',
  'background',
  'isolation',
  'color',
])

const PORTABLE_ONLY_KEYS = new Set(['readonly'])

const ANTIGRAVITY_READONLY_TOOLS = [
  'read_file',
  'search_web',
  'grep_search',
  'find_by_name',
]

const CLAUDE_READONLY_DISALLOWED = ['Write', 'Edit', 'MultiEdit', 'Bash']

export function parseAgentFrontmatter(
  markdown: string,
): ParsedAgentFrontmatter {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)
  if (!match) return { fields: {}, body: normalized, hasFrontmatter: false }

  const body = normalized.slice(match[0].length)
  const unsupported = {
    fields: {},
    body,
    hasFrontmatter: true,
    unsupported: true,
  }
  try {
    // 保留块标量的换行和折叠语义。复杂结构无法映射到通用字段时原样保留整篇文档。
    const doc = parseDocument(match[1] + '\n', { logLevel: 'error' })
    if (doc.errors.length || doc.warnings.length) return unsupported
    const data: unknown = doc.toJS({ maxAliasCount: 0 })
    if (!data || typeof data !== 'object' || Array.isArray(data))
      return unsupported
    const fields: ParsedAgentFrontmatter['fields'] = Object.create(null)
    for (const [key, value] of Object.entries(data)) {
      if (!/^[\w.-]+$/.test(key)) return unsupported
      if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
        fields[key] = value
      } else if (
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        typeof value === 'number'
      ) {
        fields[key] = String(value)
      } else return unsupported
    }
    return { fields, body, hasFrontmatter: true }
  } catch {
    return unsupported
  }
}

function formatYamlScalar(value: string): string {
  if (
    value === 'true' ||
    value === 'false' ||
    /^-?\d+(?:\.\d+)?$/.test(value)
  ) {
    return value
  }
  if (/^[a-zA-Z0-9._/-]+$/.test(value)) {
    return value
  }
  return JSON.stringify(value)
}

export function serializeAgentFrontmatter(
  fields: Record<string, string | string[]>,
  body: string,
): string {
  const lines = ['---']
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      if (!value.length) {
        lines.push(`${key}: []`)
      } else {
        lines.push(`${key}:`)
        for (const item of value) {
          lines.push(`  - ${formatYamlScalar(item)}`)
        }
      }
    } else if (value !== undefined) {
      lines.push(`${key}: ${formatYamlScalar(value)}`)
    }
  }
  lines.push('---')
  const trimmedBody = body.replace(/^\n+/, '').trimEnd()
  return trimmedBody
    ? `${lines.join('\n')}\n\n${trimmedBody}\n`
    : `${lines.join('\n')}\n`
}

function isTruthyFlag(value: string | string[] | undefined): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'true'
}

function translateModelForTarget(
  rawModel: string,
  targetId: string,
): string | undefined {
  const normalized = rawModel.trim().toLowerCase()
  const tier = MODEL_TIER_MAP[normalized]
  if (targetId === 'claude') {
    return tier ? CLAUDE_MODEL_FOR_TIER[tier] : rawModel
  }
  if (targetId === 'antigravity') {
    return tier ? ANTIGRAVITY_MODEL_FOR_TIER[tier] : 'inherit'
  }
  if (targetId === 'cursor') {
    // Cursor natively supports `inherit`, `fast`, and concrete model names;
    // omit foreign/abstract tier aliases (`balanced`, `powerful`, Claude/Antigravity tiers).
    if (tier === 'inherit') return 'inherit'
    if (tier === 'fast') return 'fast'
    if (tier) return undefined
    return rawModel
  }
  if (targetId === 'codex') {
    if (tier) return undefined
    return rawModel
  }
  return rawModel
}

export function compileAgentForTarget(
  agent: Pick<PluginAgentEntry, 'id' | 'content'>,
  targetId: string,
): string {
  const parsed = parseAgentFrontmatter(agent.content)
  if (!parsed.hasFrontmatter || parsed.unsupported) {
    return agent.content
  }

  const readonly = isTruthyFlag(parsed.fields.readonly)
  const out: Record<string, string | string[]> = {}

  if (!parsed.fields.name) {
    out.name = agent.id
  }

  for (const [key, value] of Object.entries(parsed.fields)) {
    if (PORTABLE_ONLY_KEYS.has(key)) continue
    if (targetId === 'claude' && ANTIGRAVITY_ONLY_KEYS.has(key)) continue
    if (targetId === 'antigravity' && CLAUDE_ONLY_KEYS.has(key)) continue
    if (
      (targetId === 'cursor' || targetId === 'codex') &&
      (ANTIGRAVITY_ONLY_KEYS.has(key) || CLAUDE_ONLY_KEYS.has(key))
    ) {
      continue
    }

    if (key === 'model' && typeof value === 'string') {
      const mapped = translateModelForTarget(value, targetId)
      if (mapped) out.model = mapped
      continue
    }

    out[key] = value
  }

  if (readonly) {
    if (targetId === 'claude') {
      if (!out.tools && !out.disallowedTools) {
        out.disallowedTools = CLAUDE_READONLY_DISALLOWED.join(', ')
      }
    } else if (targetId === 'antigravity') {
      if (!out.commandExecutionPolicy) {
        out.commandExecutionPolicy = 'off'
      }
      if (!out.tools) {
        out.tools = [...ANTIGRAVITY_READONLY_TOOLS]
      }
    } else if (targetId === 'cursor') {
      out.readonly = 'true'
    }
  }

  return serializeAgentFrontmatter(out, parsed.body)
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const left = [...a].sort()
  const right = [...b].sort()
  return left.every((item, idx) => item === right[idx])
}

export function normalizeAgentToCanonical(
  markdown: string,
  sourcePlatform: string,
): string {
  const parsed = parseAgentFrontmatter(markdown)
  if (!parsed.hasFrontmatter || parsed.unsupported) return markdown

  const out: Record<string, string | string[]> = {}
  let changed = false
  let restoredReadonly = false

  if (sourcePlatform === 'claude') {
    const disallowed = parsed.fields.disallowedTools
    const list = Array.isArray(disallowed)
      ? disallowed
      : typeof disallowed === 'string'
        ? disallowed
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : []
    if (
      !parsed.fields.tools &&
      sameStringSet(list, CLAUDE_READONLY_DISALLOWED)
    ) {
      restoredReadonly = true
      changed = true
    }
  } else if (sourcePlatform === 'antigravity') {
    const tools = parsed.fields.tools
    const policy = parsed.fields.commandExecutionPolicy
    if (
      policy === 'off' &&
      Array.isArray(tools) &&
      sameStringSet(tools, ANTIGRAVITY_READONLY_TOOLS)
    ) {
      restoredReadonly = true
      changed = true
    }
  } else if (sourcePlatform === 'cursor') {
    if (isTruthyFlag(parsed.fields.readonly)) {
      restoredReadonly = true
      if (
        parsed.fields.readonly !== 'true' ||
        !/^readonly:\s*true\s*$/mu.test(markdown)
      ) {
        changed = true
      }
    }
  }

  for (const [key, value] of Object.entries(parsed.fields)) {
    if (restoredReadonly) {
      if (sourcePlatform === 'claude' && key === 'disallowedTools') continue
      if (sourcePlatform === 'cursor' && key === 'readonly') continue
      if (
        sourcePlatform === 'antigravity' &&
        (key === 'commandExecutionPolicy' || key === 'tools')
      ) {
        continue
      }
    }
    if (key === 'model' && typeof value === 'string') {
      const tier = MODEL_TIER_MAP[value.trim().toLowerCase()]
      if (tier && tier !== value) {
        out.model = tier
        changed = true
        continue
      }
    }
    out[key] = value
  }

  if (restoredReadonly) {
    out.readonly = 'true'
  }

  return changed ? serializeAgentFrontmatter(out, parsed.body) : markdown
}
