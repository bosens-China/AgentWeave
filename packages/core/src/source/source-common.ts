import { posix } from 'node:path'
import type {
  CoreTree,
  PluginMcpEntry,
  PluginMeta,
  PluginSkillEntry,
} from '../types.js'

export const RESERVED_DOT_DIRS = new Set([
  '.git',
  '.github',
  '.agents',
  '.claude-plugin',
  '.cursor-plugin',
  '.codex-plugin',
  '.antigravity-plugin',
  '.agentweave-runtime',
  '.vscode',
  '.idea',
  '.assets',
  '.scripts',
  '.cache',
  '.prompts',
  '.config',
  '.husky',
  '.changeset',
])

const KNOWN_META_KEYS = new Set([
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'logo',
  'displayName',
  'category',
  'suggestedPrompts',
])

const STRIPPED_META_KEYS = new Set([
  '$schema',
  'skills',
  'mcpServers',
  'mcp_servers',
])

export const PLATFORM_DIR_PATTERN = /^\.([a-z0-9][a-z0-9_-]{0,63})$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function encodeBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

export function decodeBase64(data: string): string {
  return Buffer.from(data, 'base64')
    .toString('utf8')
    .replace(/^\uFEFF/, '')
}

export function encodeJson(value: unknown): string {
  return encodeBase64(`${JSON.stringify(value, null, 2)}\n`)
}

export function subtree<T>(
  record: Record<string, T> | undefined,
  directory: string,
): Record<string, T> {
  const prefix = directory ? `${directory}/` : ''
  const result: Record<string, T> = {}
  for (const [path, value] of Object.entries(record ?? {})) {
    if (path.startsWith(prefix)) {
      result[path.slice(prefix.length)] = value
    }
  }
  return result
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
    frontmatter[key] = rawValue.replace(/^['"]|['"]$/g, '')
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

export function toCursorAlwaysApplyMdc(
  markdown: string,
  fallbackDescription: string,
): string {
  const { frontmatter, body } = splitFrontmatter(markdown)
  const description = frontmatter.description || fallbackDescription
  const lines = ['---']
  lines.push(`description: ${JSON.stringify(description)}`)
  lines.push('alwaysApply: true')
  lines.push('---')
  const trimmedBody = body.trim()
  return trimmedBody
    ? `${lines.join('\n')}\n\n${trimmedBody}\n`
    : `${lines.join('\n')}\n`
}

export function readJsonFile(
  files: Record<string, string>,
  path: string,
): Record<string, unknown> | null {
  if (!Object.hasOwn(files, path)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(decodeBase64(files[path]))
  } catch {
    throw new Error(`${path} 必须是有效的 UTF-8 JSON 对象`)
  }
  if (!isRecord(parsed)) {
    throw new Error(`${path} 必须是 JSON 对象`)
  }
  return parsed
}

export function extractMeta(
  manifest: Record<string, unknown>,
  fallbackId: string,
): PluginMeta {
  const name =
    typeof manifest.name === 'string' && manifest.name.trim()
      ? manifest.name.trim()
      : fallbackId
  const meta: PluginMeta = { id: name, name }
  if (typeof manifest.version === 'string' && manifest.version.trim()) {
    meta.version = manifest.version.trim()
  }
  if (typeof manifest.description === 'string' && manifest.description.trim()) {
    meta.description = manifest.description.trim()
  }
  if (typeof manifest.author === 'string' && manifest.author.trim()) {
    meta.author = manifest.author.trim()
  } else if (
    isRecord(manifest.author) &&
    typeof manifest.author.name === 'string' &&
    manifest.author.name.trim()
  ) {
    meta.author = {
      name: manifest.author.name.trim(),
      ...(typeof manifest.author.email === 'string' &&
        manifest.author.email.trim() && {
          email: manifest.author.email.trim(),
        }),
      ...(typeof manifest.author.url === 'string' &&
        manifest.author.url.trim() && { url: manifest.author.url.trim() }),
    }
  }
  if (typeof manifest.homepage === 'string' && manifest.homepage.trim()) {
    meta.homepage = manifest.homepage.trim()
  }
  if (typeof manifest.repository === 'string' && manifest.repository.trim()) {
    meta.repository = manifest.repository.trim()
  }
  if (typeof manifest.license === 'string' && manifest.license.trim()) {
    meta.license = manifest.license.trim()
  }
  if (
    Array.isArray(manifest.keywords) &&
    manifest.keywords.every((item) => typeof item === 'string')
  ) {
    meta.keywords = manifest.keywords
  }
  if (typeof manifest.logo === 'string' && manifest.logo.trim()) {
    meta.logo = manifest.logo.trim()
  }
  if (typeof manifest.displayName === 'string' && manifest.displayName.trim()) {
    meta.displayName = manifest.displayName.trim()
  }
  if (typeof manifest.category === 'string' && manifest.category.trim()) {
    meta.category = manifest.category.trim()
  }
  if (
    Array.isArray(manifest.suggestedPrompts) &&
    manifest.suggestedPrompts.every((item) => typeof item === 'string')
  ) {
    meta.suggestedPrompts = manifest.suggestedPrompts
  }
  // Extract Codex interface display fields back into clean canonical meta if absent at top-level.
  if (isRecord(manifest.interface)) {
    const ui = manifest.interface
    if (
      !meta.displayName &&
      typeof ui.displayName === 'string' &&
      ui.displayName.trim()
    ) {
      meta.displayName = ui.displayName.trim()
    }
    if (
      !meta.category &&
      typeof ui.category === 'string' &&
      ui.category.trim()
    ) {
      meta.category = ui.category.trim()
    }
    if (
      !meta.suggestedPrompts &&
      Array.isArray(ui.defaultPrompt) &&
      ui.defaultPrompt.every((item) => typeof item === 'string')
    ) {
      meta.suggestedPrompts = ui.defaultPrompt
    }
  }
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(manifest)) {
    if (!KNOWN_META_KEYS.has(key) && !STRIPPED_META_KEYS.has(key)) {
      extra[key] = value
    }
  }
  if (Object.keys(extra).length) meta.extra = extra
  return meta
}

export function collectSkillsFromDir(
  tree: CoreTree,
  skillsDir: string,
  consumed: Set<string>,
): PluginSkillEntry[] {
  const prefix = skillsDir ? `${skillsDir}/` : ''
  const entries: PluginSkillEntry[] = []
  const skillRoots: string[] = []
  const paths = Object.keys(tree.files).sort(
    (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
  )
  for (const path of paths) {
    if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md')) continue
    const dir = posix.dirname(path)
    if (skillRoots.some((existing) => dir.startsWith(`${existing}/`))) continue
    skillRoots.push(dir)
    const id = posix.basename(dir)
    const files = subtree(tree.files, dir)
    const modes = subtree(tree.modes, dir)
    for (const rel of Object.keys(files)) {
      consumed.add(`${dir}/${rel}`)
    }
    entries.push({
      id,
      files,
      ...(Object.keys(modes).length && { modes }),
    })
  }
  return entries
}

function normalizeRootVarsDeep(
  value: unknown,
  fromVars: string[],
  toVar: string,
): unknown {
  if (typeof value === 'string') {
    let result = value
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

function normalizeCanonicalMcpServer(
  raw: Record<string, unknown>,
  extraRootVars: string[] = [],
): Record<string, unknown> {
  const vars = ['${CLAUDE_PLUGIN_ROOT}', '${PLUGIN_ROOT}', ...extraRootVars]
  const normalized = normalizeRootVarsDeep(
    raw,
    vars,
    '${PLUGIN_ROOT}',
  ) as Record<string, unknown>
  if (
    typeof normalized.serverUrl === 'string' &&
    typeof normalized.url !== 'string'
  ) {
    const { serverUrl, ...rest } = normalized
    return { ...rest, url: serverUrl }
  }
  return normalized
}

export function readMcpEntries(
  files: Record<string, string>,
  mcpPath: string,
  extraRootVars: string[] = [],
): PluginMcpEntry[] {
  const doc = readJsonFile(files, mcpPath)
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
      config: normalizeCanonicalMcpServer(value, extraRootVars),
    })
  }
  return entries
}

export function collectMarkdownDir(
  files: Record<string, string>,
  directory: string,
  extensions: string[],
  consumed: Set<string>,
): { id: string; filename: string; content: string; path: string }[] {
  const prefix = `${directory}/`
  const items: {
    id: string
    filename: string
    content: string
    path: string
  }[] = []
  for (const path of Object.keys(files).sort()) {
    if (!path.startsWith(prefix)) continue
    const rel = path.slice(prefix.length)
    if (rel.includes('/')) continue
    const ext = extensions.find((candidate) => rel.endsWith(candidate))
    if (!ext) continue
    consumed.add(path)
    items.push({
      id: rel.slice(0, -ext.length),
      filename: rel,
      content: decodeBase64(files[path]),
      path,
    })
  }
  return items
}
