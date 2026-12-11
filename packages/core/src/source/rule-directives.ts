import type { PluginRuleEntry } from '../types.js'

export type CursorRuleDirective = {
  description?: string
  globs?: string
  alwaysApply?: boolean
}

const CURSOR_DIRECTIVE_RE =
  /[ \t]*<!--\s*agentweave:cursor(?:\s+([\s\S]*?))?\s*-->[ \t]*(?:\r?\n)?/gu

export function unquoteDirectiveValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (typeof parsed === 'string') return parsed
      } catch {
        // Fall back to simple quote stripping.
      }
      return trimmed.slice(1, -1)
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

export function splitFrontmatter(markdown: string): {
  frontmatter: Record<string, string>
  body: string
  hasFrontmatter: boolean
} {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)
  if (!match) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false }
  }
  const frontmatter: Record<string, string> = {}
  for (const line of match[1].split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const rawValue = line.slice(colon + 1).trim()
    if (!key) continue
    frontmatter[key] = unquoteDirectiveValue(rawValue)
  }
  return {
    frontmatter,
    body: normalized.slice(match[0].length),
    hasFrontmatter: true,
  }
}

export function stripFrontmatter(markdown: string): string {
  return splitFrontmatter(markdown).body.trim()
}

export function extractCursorRuleDirective(markdown: string): {
  directive: CursorRuleDirective | null
  body: string
} {
  const normalized = markdown.replace(/\r\n/g, '\n')
  const directive: CursorRuleDirective = {}
  let found = false
  const stripped = normalized.replace(
    CURSOR_DIRECTIVE_RE,
    (_full, inner?: string) => {
      found = true
      for (const rawLine of (inner ?? '').split('\n')) {
        const line = rawLine.trim()
        if (!line) continue
        const colon = line.indexOf(':')
        if (colon <= 0) continue
        const key = line.slice(0, colon).trim()
        const value = unquoteDirectiveValue(line.slice(colon + 1))
        if (key === 'description' && value) {
          directive.description = value
        } else if (key === 'globs' && value) {
          directive.globs = value
        } else if (key === 'alwaysApply') {
          if (value === 'true') directive.alwaysApply = true
          else if (value === 'false') directive.alwaysApply = false
        }
      }
      return ''
    },
  )
  return {
    directive: found ? directive : null,
    body: stripped.replace(/^\n+/, '').trimEnd(),
  }
}

export function stripPlatformRuleDirectives(markdown: string): string {
  return extractCursorRuleDirective(markdown).body.trim()
}

export function formatCursorRuleDirective(
  directive: CursorRuleDirective,
): string {
  const lines = ['<!-- agentweave:cursor']
  if (directive.description) {
    lines.push(`description: ${JSON.stringify(directive.description)}`)
  }
  if (directive.globs) {
    lines.push(`globs: ${JSON.stringify(directive.globs)}`)
  }
  if (directive.alwaysApply !== undefined) {
    lines.push(`alwaysApply: ${directive.alwaysApply}`)
  }
  lines.push('-->')
  return lines.join('\n')
}

export function cleanRuleBodyForPlainTarget(markdown: string): string {
  return stripPlatformRuleDirectives(stripFrontmatter(markdown))
}

export function formatRulesForInstructionBlock(
  rules: ReadonlyArray<Pick<PluginRuleEntry, 'filename' | 'content'>>,
): string {
  const entries = rules
    .map((rule) => ({
      filename: rule.filename,
      body: cleanRuleBodyForPlainTarget(rule.content),
    }))
    .filter((entry) => Boolean(entry.body))
    .sort((a, b) => a.filename.localeCompare(b.filename))
  if (!entries.length) return ''
  if (entries.length === 1) return entries[0].body
  return entries
    .map((entry) => `## ${entry.filename}\n${entry.body}`)
    .join('\n\n')
}

export function toCursorRuleMdc(
  markdown: string,
  fallbackDescription: string,
): string {
  const { frontmatter, body } = splitFrontmatter(markdown)
  const { directive, body: cleanBody } = extractCursorRuleDirective(body)
  const description =
    directive?.description || frontmatter.description || fallbackDescription
  const alwaysApply =
    directive?.alwaysApply ?? (directive?.globs ? false : true)
  const lines = ['---']
  lines.push(`description: ${JSON.stringify(description)}`)
  if (directive?.globs) {
    lines.push(`globs: ${JSON.stringify(directive.globs)}`)
  }
  lines.push(`alwaysApply: ${alwaysApply}`)
  lines.push('---')
  const trimmedBody = cleanBody.trim()
  return trimmedBody
    ? `${lines.join('\n')}\n\n${trimmedBody}\n`
    : `${lines.join('\n')}\n`
}

export function toCursorAlwaysApplyMdc(
  markdown: string,
  fallbackDescription: string,
): string {
  return toCursorRuleMdc(markdown, fallbackDescription)
}
