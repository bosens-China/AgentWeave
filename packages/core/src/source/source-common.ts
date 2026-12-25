import { posix } from 'node:path'
import { readMcpEntriesFromDoc } from './mcp-extract.js'
import type {
  CoreTree,
  PluginMcpEntry,
  PluginMeta,
  PluginSkillEntry,
} from '../types.js'

export {
  cleanRuleBodyForPlainTarget,
  extractCursorRuleDirective,
  extractNativeRules,
  formatCursorRuleDirective,
  formatPortableRuleFrontmatter,
  formatRulesForInstructionBlock,
  parsePortableRuleFrontmatter,
  splitFrontmatter,
  stripFrontmatter,
  stripPlatformRuleDirectives,
  toAntigravityRule,
  toCursorAlwaysApplyMdc,
  toCursorRuleMdc,
  type AntigravityCompiledRule,
  type CursorRuleDirective,
  type PortableRuleMeta,
} from './rule-directives.js'
export {
  compileAgentForTarget,
  normalizeAgentToCanonical,
  parseAgentFrontmatter,
} from './agent-directives.js'
export {
  compileAgentToCodexToml,
  parseCodexAgentToml,
  parseCodexAgentTomlToMarkdown,
} from './codex-agents.js'
export { compileHooksForTarget, parseStandardHooks } from './hooks.js'
export {
  extractNativeHooksToStandard,
  extractReferencedPluginPaths,
} from './hooks-extract.js'

export const RESERVED_DOT_DIRS = new Set([
  '.git',
  '.github',
  '.agents',
  '.claude-plugin',
  '.cursor-plugin',
  '.codex-plugin',
  '.antigravity-plugin',
  '.agentweave-runtime',
  '.agentweave-source',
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
  'protocolVersion',
  'agentweave',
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
  'hooks',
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
  if (manifest.protocolVersion !== undefined) {
    if (
      typeof manifest.protocolVersion !== 'number' ||
      !Number.isInteger(manifest.protocolVersion) ||
      manifest.protocolVersion < 1
    ) {
      throw new Error('plugin.json 的 protocolVersion 必须是正整数')
    }
    meta.protocolVersion = manifest.protocolVersion
  }
  if (manifest.agentweave !== undefined) {
    if (
      typeof manifest.agentweave !== 'string' ||
      !manifest.agentweave.trim()
    ) {
      throw new Error('plugin.json 的 agentweave 版本要求必须是非空字符串')
    }
    meta.agentweave = manifest.agentweave.trim()
  } else if (
    isRecord(manifest.engines) &&
    manifest.engines.agentweave !== undefined
  ) {
    if (
      typeof manifest.engines.agentweave !== 'string' ||
      !manifest.engines.agentweave.trim()
    ) {
      throw new Error('plugin.json 的 engines.agentweave 必须是非空字符串')
    }
    meta.agentweave = manifest.engines.agentweave.trim()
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
  const openAiExt =
    isRecord(manifest.extensions) && isRecord(manifest.extensions['com.openai'])
      ? manifest.extensions['com.openai']
      : undefined
  const ui = isRecord(openAiExt?.interface)
    ? openAiExt.interface
    : isRecord(manifest.interface)
      ? manifest.interface
      : undefined
  if (ui) {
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
    if (key === 'engines' && isRecord(value) && 'agentweave' in value) {
      const restEngines = Object.fromEntries(
        Object.entries(value).filter(([k]) => k !== 'agentweave'),
      )
      if (Object.keys(restEngines).length) extra.engines = restEngines
      continue
    }
    if (
      key === 'extensions' &&
      isRecord(value) &&
      isRecord(value['com.openai'])
    ) {
      const restOpenAi: Record<string, unknown> = {}
      for (const [ok, ov] of Object.entries(value['com.openai'])) {
        if (ok === 'hooks' && typeof ov === 'string') continue
        if (ok === 'interface' && isRecord(ov)) {
          const restUi = Object.fromEntries(
            Object.entries(ov).filter(
              ([uk]) =>
                ![
                  'displayName',
                  'shortDescription',
                  'developerName',
                  'category',
                  'defaultPrompt',
                ].includes(uk),
            ),
          )
          if (Object.keys(restUi).length) restOpenAi.interface = restUi
          continue
        }
        restOpenAi[ok] = ov
      }
      const restExt: Record<string, unknown> = {}
      for (const [ek, ev] of Object.entries(value)) {
        if (ek === 'com.openai') {
          if (Object.keys(restOpenAi).length) restExt[ek] = restOpenAi
        } else {
          restExt[ek] = ev
        }
      }
      if (Object.keys(restExt).length) extra.extensions = restExt
      continue
    }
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

export function readMcpEntries(
  files: Record<string, string>,
  mcpPath: string,
  extraRootVars: string[] = [],
  sourcePlatform?: string,
  extraDataVars: string[] = [],
): PluginMcpEntry[] {
  return readMcpEntriesFromDoc(
    readJsonFile(files, mcpPath),
    extraRootVars,
    sourcePlatform,
    extraDataVars,
  )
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
