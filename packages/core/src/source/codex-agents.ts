import { codexAgentManagedHeader } from '@agentweave/protocol/node'
import {
  MODEL_TIER_MAP,
  parseAgentFrontmatter,
  serializeAgentFrontmatter,
} from './agent-directives.js'
import type { PluginAgentEntry } from '../types.js'

const CODEX_EFFORT_FOR_TIER: Partial<
  Record<'fast' | 'balanced' | 'powerful', string>
> = {
  fast: 'low',
  balanced: 'medium',
  powerful: 'high',
}

const TIER_FOR_CODEX_EFFORT: Record<string, 'fast' | 'balanced' | 'powerful'> =
  {
    low: 'fast',
    medium: 'balanced',
    high: 'powerful',
  }

function formatTomlBasicString(value: string): string {
  return JSON.stringify(value).replace(/\u007f/gu, '\\u007f')
}

function formatTomlMultilineString(value: string): string {
  const normalized = value.replace(/\r\n?/gu, '\n')
  if (!normalized.includes('\n')) {
    return formatTomlBasicString(normalized)
  }
  const escaped = normalized
    .replace(/\\/gu, '\\\\')
    // Escape control characters other than \t and \n
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu, (ch) => {
      const code = ch.charCodeAt(0).toString(16).padStart(4, '0')
      return `\\u${code}`
    })
    .replace(/"{3,}/gu, (quotes) => quotes.replace(/"/gu, '\\"'))
  return `"""\n${escaped}\n"""`
}

export function compileAgentToCodexToml(
  agent: Pick<PluginAgentEntry, 'id' | 'content'>,
  pluginName: string,
): string {
  const parsed = parseAgentFrontmatter(agent.content)
  const fields =
    parsed.hasFrontmatter && !parsed.unsupported ? parsed.fields : {}

  const name =
    typeof fields.name === 'string' && fields.name.trim()
      ? fields.name.trim()
      : agent.id
  const description =
    typeof fields.description === 'string' && fields.description.trim()
      ? fields.description.trim()
      : name
  const instructions = (
    parsed.hasFrontmatter && !parsed.unsupported ? parsed.body : agent.content
  )
    .replace(/\r\n?/gu, '\n')
    .replace(/^\n+/u, '')
    .trimEnd()
  const readonly =
    typeof fields.readonly === 'string' &&
    fields.readonly.trim().toLowerCase() === 'true'

  let model: string | undefined
  let reasoningEffort =
    typeof fields.model_reasoning_effort === 'string' &&
    fields.model_reasoning_effort.trim()
      ? fields.model_reasoning_effort.trim()
      : typeof fields.effort === 'string' && fields.effort.trim()
        ? fields.effort.trim()
        : undefined

  if (typeof fields.model === 'string' && fields.model.trim()) {
    const rawModel = fields.model.trim()
    const tier = MODEL_TIER_MAP[rawModel.toLowerCase()]
    if (!tier) {
      model = rawModel
    } else if (tier !== 'inherit' && !reasoningEffort) {
      reasoningEffort = CODEX_EFFORT_FOR_TIER[tier]
    }
  }

  const lines: string[] = [
    codexAgentManagedHeader(pluginName),
    `name = ${formatTomlBasicString(name)}`,
    `description = ${formatTomlBasicString(description)}`,
  ]
  if (model) {
    lines.push(`model = ${formatTomlBasicString(model)}`)
  }
  if (reasoningEffort) {
    lines.push(
      `model_reasoning_effort = ${formatTomlBasicString(reasoningEffort)}`,
    )
  }
  lines.push(
    `developer_instructions = ${formatTomlMultilineString(instructions)}`,
  )
  if (readonly) {
    lines.push('', '[features]', 'shell_tool = false')
  }
  return `${lines.join('\n')}\n`
}

type ParsedCodexToml = {
  name?: string
  description?: string
  developer_instructions?: string
  model?: string
  model_reasoning_effort?: string
  shellToolDisabled?: boolean
}

function unescapeTomlBasic(raw: string, multiline: boolean): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[i + 1]
    if (next === undefined) {
      out += '\\'
      break
    }
    if (
      multiline &&
      (next === '\n' || next === '\r' || next === ' ' || next === '\t')
    ) {
      let j = i + 1
      let sawNewline = false
      while (j < raw.length) {
        const ws = raw[j]
        if (ws === '\n' || ws === '\r') {
          sawNewline = true
          j += 1
        } else if (ws === ' ' || ws === '\t') {
          j += 1
        } else {
          break
        }
      }
      if (sawNewline) {
        i = j - 1
        continue
      }
    }
    switch (next) {
      case 'b':
        out += '\b'
        i += 1
        break
      case 't':
        out += '\t'
        i += 1
        break
      case 'n':
        out += '\n'
        i += 1
        break
      case 'f':
        out += '\f'
        i += 1
        break
      case 'r':
        out += '\r'
        i += 1
        break
      case '"':
        out += '"'
        i += 1
        break
      case '\\':
        out += '\\'
        i += 1
        break
      case 'u': {
        const hex = raw.slice(i + 2, i + 6)
        if (/^[0-9a-fA-F]{4}$/u.test(hex)) {
          out += String.fromCodePoint(Number.parseInt(hex, 16))
          i += 5
        } else {
          out += '\\u'
          i += 1
        }
        break
      }
      case 'U': {
        const hex = raw.slice(i + 2, i + 10)
        if (/^[0-9a-fA-F]{8}$/u.test(hex)) {
          out += String.fromCodePoint(Number.parseInt(hex, 16))
          i += 9
        } else {
          out += '\\U'
          i += 1
        }
        break
      }
      default:
        out += next
        i += 1
        break
    }
  }
  return out
}

function skipWsAndComments(src: string, start: number): number {
  let i = start
  while (i < src.length) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
    } else if (ch === '#') {
      while (i < src.length && src[i] !== '\n') i += 1
    } else {
      break
    }
  }
  return i
}

function parseTomlValue(
  src: string,
  start: number,
): { value: string | boolean | undefined; next: number } {
  let i = start
  while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i += 1

  if (src.startsWith('"""', i)) {
    i += 3
    if (src[i] === '\r' && src[i + 1] === '\n') i += 2
    else if (src[i] === '\n') i += 1
    let body = ''
    while (i < src.length) {
      if (src[i] === '\\' && i + 1 < src.length) {
        body += src[i] + src[i + 1]
        i += 2
        continue
      }
      if (src.startsWith('"""', i)) {
        // Handle up to 2 extra quotes right before closing """
        let q = i + 3
        while (q < src.length && src[q] === '"' && q - (i + 3) < 2) q += 1
        body += '"'.repeat(q - (i + 3))
        i = q
        break
      }
      body += src[i]
      i += 1
    }
    return { value: unescapeTomlBasic(body, true), next: i }
  }

  if (src.startsWith("'''", i)) {
    i += 3
    if (src[i] === '\r' && src[i + 1] === '\n') i += 2
    else if (src[i] === '\n') i += 1
    const end = src.indexOf("'''", i)
    if (end === -1) return { value: src.slice(i), next: src.length }
    return { value: src.slice(i, end), next: end + 3 }
  }

  if (src[i] === '"') {
    i += 1
    let body = ''
    while (i < src.length && src[i] !== '"' && src[i] !== '\n') {
      if (src[i] === '\\' && i + 1 < src.length) {
        body += src[i] + src[i + 1]
        i += 2
        continue
      }
      body += src[i]
      i += 1
    }
    if (src[i] === '"') i += 1
    return { value: unescapeTomlBasic(body, false), next: i }
  }

  if (src[i] === "'") {
    i += 1
    const end = src.indexOf("'", i)
    if (end === -1) return { value: src.slice(i), next: src.length }
    return { value: src.slice(i, end), next: end + 1 }
  }

  let end = i
  while (
    end < src.length &&
    src[end] !== '\n' &&
    src[end] !== '\r' &&
    src[end] !== '#'
  ) {
    end += 1
  }
  const token = src.slice(i, end).trim()
  if (token === 'true') return { value: true, next: end }
  if (token === 'false') return { value: false, next: end }
  return { value: undefined, next: end }
}

export function parseCodexAgentToml(rawToml: string): ParsedCodexToml {
  const src = rawToml.replace(/^\uFEFF/u, '')
  const result: ParsedCodexToml = {}
  let section = ''
  let i = 0

  while (i < src.length) {
    i = skipWsAndComments(src, i)
    if (i >= src.length) break

    if (src[i] === '[') {
      const close = src.indexOf(']', i + 1)
      if (close === -1) break
      section = src
        .slice(i + 1, close)
        .trim()
        .replace(/^\[|\]$/gu, '')
        .trim()
      i = close + 1
      while (i < src.length && src[i] !== '\n') i += 1
      continue
    }

    const lineEnd = src.indexOf('\n', i)
    const eq = src.indexOf('=', i)
    if (eq === -1 || (lineEnd !== -1 && eq > lineEnd)) {
      i = lineEnd === -1 ? src.length : lineEnd + 1
      continue
    }

    const key = src
      .slice(i, eq)
      .trim()
      .replace(/^["']|["']$/gu, '')
    const { value, next } = parseTomlValue(src, eq + 1)
    i = next
    while (i < src.length && src[i] !== '\n') i += 1

    if (!section) {
      if (key === 'name' && typeof value === 'string') result.name = value
      else if (key === 'description' && typeof value === 'string')
        result.description = value
      else if (key === 'developer_instructions' && typeof value === 'string')
        result.developer_instructions = value
      else if (key === 'model' && typeof value === 'string')
        result.model = value
      else if (key === 'model_reasoning_effort' && typeof value === 'string')
        result.model_reasoning_effort = value
    } else if (section === 'features') {
      if (key === 'shell_tool' && value === false) {
        result.shellToolDisabled = true
      }
    }
  }

  return result
}

export function parseCodexAgentTomlToMarkdown(
  id: string,
  rawToml: string,
): string {
  const parsed = parseCodexAgentToml(rawToml)
  const fields: Record<string, string | string[]> = {
    name: parsed.name?.trim() || id,
  }
  if (parsed.description?.trim()) {
    fields.description = parsed.description.trim()
  }
  if (parsed.model?.trim()) {
    fields.model = parsed.model.trim()
    if (parsed.model_reasoning_effort?.trim()) {
      fields.model_reasoning_effort = parsed.model_reasoning_effort.trim()
    }
  } else if (parsed.model_reasoning_effort?.trim()) {
    const effort = parsed.model_reasoning_effort.trim().toLowerCase()
    const mappedTier = TIER_FOR_CODEX_EFFORT[effort]
    if (mappedTier) {
      fields.model = mappedTier
    } else {
      fields.model_reasoning_effort = parsed.model_reasoning_effort.trim()
    }
  }
  if (parsed.shellToolDisabled) {
    fields.readonly = 'true'
  }
  const body = (parsed.developer_instructions ?? '')
    .replace(/\r\n/gu, '\n')
    .trimEnd()
  return serializeAgentFrontmatter(fields, body)
}
