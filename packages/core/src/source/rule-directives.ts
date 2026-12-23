import type { PluginRuleEntry } from '../types.js'

export type CursorRuleDirective = {
  description?: string
  globs?: string
  alwaysApply?: boolean
}

export type PortableRuleMeta = {
  description?: string
  globs?: string
  alwaysApply?: boolean
}

export type AntigravityCompiledRule =
  | { kind: 'always-on'; body: string }
  | { kind: 'named'; filename: string; content: string }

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

export function formatPortableRuleFrontmatter(
  meta: PortableRuleMeta,
  body: string,
): string {
  const lines = ['---']
  if (meta.description) {
    lines.push(`description: ${JSON.stringify(meta.description)}`)
  }
  if (meta.globs) {
    lines.push(`globs: ${JSON.stringify(meta.globs)}`)
  }
  if (meta.alwaysApply !== undefined) {
    lines.push(`alwaysApply: ${meta.alwaysApply}`)
  }
  lines.push('---')
  const trimmedBody = body.trim()
  return trimmedBody
    ? `${lines.join('\n')}\n\n${trimmedBody}\n`
    : `${lines.join('\n')}\n`
}

export function parsePortableRuleFrontmatter(
  frontmatter: Record<string, string>,
): PortableRuleMeta {
  const meta: PortableRuleMeta = {}
  if (frontmatter.description) meta.description = frontmatter.description
  if (frontmatter.globs) meta.globs = frontmatter.globs
  if (frontmatter.alwaysApply === 'true') meta.alwaysApply = true
  else if (frontmatter.alwaysApply === 'false') meta.alwaysApply = false
  return meta
}

export function cleanRuleBodyForPlainTarget(markdown: string): string {
  return stripPlatformRuleDirectives(stripFrontmatter(markdown))
}

export function formatRulesForInstructionBlock(
  rules: ReadonlyArray<Pick<PluginRuleEntry, 'filename' | 'content'>>,
): string {
  const entries = rules
    .map((rule) => {
      const { frontmatter } = splitFrontmatter(rule.content)
      const meta = parsePortableRuleFrontmatter(frontmatter)
      const body = cleanRuleBodyForPlainTarget(rule.content)
      if (!body) return { filename: rule.filename, body: '' }
      const annotated = meta.globs
        ? `> 适用范围：${meta.globs}\n\n${body}`
        : body
      return { filename: rule.filename, body: annotated }
    })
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
  const portable = parsePortableRuleFrontmatter(frontmatter)
  const { directive, body: cleanBody } = extractCursorRuleDirective(body)
  const description =
    directive?.description || portable.description || fallbackDescription
  const globs = directive?.globs || portable.globs
  const alwaysApply =
    directive?.alwaysApply ?? portable.alwaysApply ?? (globs ? false : true)
  const lines = ['---']
  lines.push(`description: ${JSON.stringify(description)}`)
  if (globs) {
    lines.push(`globs: ${JSON.stringify(globs)}`)
  }
  lines.push(`alwaysApply: ${alwaysApply}`)
  lines.push('---')
  const trimmedBody = cleanBody.trim()
  return trimmedBody
    ? `${lines.join('\n')}\n\n${trimmedBody}\n`
    : `${lines.join('\n')}\n`
}

export function toAntigravityRule(
  markdown: string,
  id: string,
): AntigravityCompiledRule {
  const { frontmatter, body } = splitFrontmatter(markdown)
  const portable = parsePortableRuleFrontmatter(frontmatter)
  const cleanBody = stripPlatformRuleDirectives(body)
  const isConditional =
    Boolean(portable.globs) || portable.alwaysApply === false

  if (!isConditional) {
    return { kind: 'always-on', body: cleanBody }
  }

  const lines = ['---']
  if (portable.globs) {
    lines.push('trigger: glob')
    lines.push(`globs: ${JSON.stringify(portable.globs)}`)
    if (portable.description) {
      lines.push(`description: ${JSON.stringify(portable.description)}`)
    }
  } else if (portable.description) {
    lines.push('trigger: model_decision')
    lines.push(`description: ${JSON.stringify(portable.description)}`)
  } else {
    lines.push('trigger: manual')
  }
  lines.push('---')
  const content = cleanBody
    ? `${lines.join('\n')}\n\n${cleanBody}\n`
    : `${lines.join('\n')}\n`
  return {
    kind: 'named',
    filename: `rules/${id}.md`,
    content,
  }
}

export function toCursorAlwaysApplyMdc(
  markdown: string,
  fallbackDescription: string,
): string {
  return toCursorRuleMdc(markdown, fallbackDescription)
}

export function extractNativeRules(
  files: Record<string, string>,
  consumed: Set<string>,
  decode: (data: string) => string,
): PluginRuleEntry[] {
  const rules: PluginRuleEntry[] = []
  for (const path of Object.keys(files).sort()) {
    if (consumed.has(path) || !path.startsWith('rules/')) continue
    const rel = path.slice('rules/'.length)
    if (rel.includes('/')) continue
    if (rel.endsWith('.mdc')) {
      consumed.add(path)
      const content = decode(files[path])
      const { frontmatter, body } = splitFrontmatter(content)
      const id = rel.slice(0, -'.mdc'.length)
      const trimmedBody = body.trim()
      const isPlainAlwaysApply =
        frontmatter.alwaysApply === 'true' && !frontmatter.globs
      if (isPlainAlwaysApply) {
        const clean = frontmatter.description
          ? `---\ndescription: ${JSON.stringify(frontmatter.description)}\n---\n\n${trimmedBody}\n`
          : `${trimmedBody}\n`
        rules.push({ id, filename: `${id}.md`, content: clean })
      } else {
        const alwaysApply =
          frontmatter.alwaysApply === 'true'
            ? true
            : frontmatter.alwaysApply === 'false' || Boolean(frontmatter.globs)
              ? false
              : undefined
        const restored = formatPortableRuleFrontmatter(
          {
            ...(frontmatter.description && {
              description: frontmatter.description,
            }),
            ...(frontmatter.globs && { globs: frontmatter.globs }),
            ...(alwaysApply !== undefined && { alwaysApply }),
          },
          trimmedBody,
        )
        rules.push({ id, filename: `${id}.md`, content: restored })
      }
    } else if (rel.endsWith('.md')) {
      consumed.add(path)
      const rawContent = decode(files[path])
      const id = rel.slice(0, -'.md'.length)
      if (id === 'AGENTS' || id === 'GEMINI') {
        rules.push({
          id: 'default',
          filename: 'default.md',
          content: rawContent,
        })
        continue
      }
      const { frontmatter, body, hasFrontmatter } = splitFrontmatter(rawContent)
      if (hasFrontmatter && frontmatter.trigger) {
        const trigger = frontmatter.trigger.trim()
        if (trigger === 'always_on') {
          const restored = frontmatter.description
            ? formatPortableRuleFrontmatter(
                { description: frontmatter.description, alwaysApply: true },
                body,
              )
            : `${body.trim()}\n`
          rules.push({ id, filename: rel, content: restored })
        } else {
          const restored = formatPortableRuleFrontmatter(
            {
              ...(frontmatter.description && {
                description: frontmatter.description,
              }),
              ...(frontmatter.globs && { globs: frontmatter.globs }),
              alwaysApply: false,
            },
            body,
          )
          rules.push({ id, filename: rel, content: restored })
        }
      } else {
        rules.push({
          id,
          filename: rel,
          content: rawContent,
        })
      }
    }
  }
  return rules
}
