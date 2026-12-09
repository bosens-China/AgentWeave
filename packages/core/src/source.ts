import { posix } from 'node:path'
import {
  AGENTWEAVE_CONFIG_FILES,
  BUILD_MANIFEST_FILE,
  BUILTIN_TARGET_IDS,
  FIXED_SOURCE_PATHS,
  platformFolderFor,
  resolveSourceConfig,
} from './config.js'
import { BUILTIN_COMPILE_SPECS } from './targets.js'
import type {
  CoreTree,
  PluginAgentEntry,
  PluginMcpEntry,
  PluginMeta,
  PluginRuleEntry,
  PluginSkillEntry,
  PluginSource,
  SourceConfigInput,
  TargetCompileSpec,
} from './types.js'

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

const PLATFORM_DIR_PATTERN = /^\.([a-z0-9][a-z0-9_-]{0,63})$/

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

function readJsonFile(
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

function extractMeta(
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

function collectSkillsFromDir(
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

function readMcpEntries(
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

function collectMarkdownDir(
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

export function readPluginSource(
  tree: CoreTree,
  options?: {
    config?: SourceConfigInput
    fallbackId?: string
    privateDirMap?: Record<string, string>
    mergeConfigPluginAsDefaults?: boolean
  },
): PluginSource {
  const config = resolveSourceConfig(options?.config)
  const fileManifest = readJsonFile(tree.files, FIXED_SOURCE_PATHS.manifest)
  const mergedManifest: Record<string, unknown> | null =
    fileManifest || config.plugin
      ? options?.mergeConfigPluginAsDefaults
        ? {
            ...(config.plugin ?? {}),
            ...(fileManifest ?? {}),
          }
        : {
            ...(fileManifest ?? {}),
            ...(config.plugin ?? {}),
          }
      : null
  if (!mergedManifest) {
    throw new Error(
      `插件源码缺少清单文件 ${FIXED_SOURCE_PATHS.manifest}（或在 agentweave.config.ts 中配置 plugin 字段）`,
    )
  }
  const meta = extractMeta(mergedManifest, options?.fallbackId ?? 'plugin')
  const consumed = new Set<string>([
    FIXED_SOURCE_PATHS.manifest,
    BUILD_MANIFEST_FILE,
    ...AGENTWEAVE_CONFIG_FILES,
  ])

  const skills = collectSkillsFromDir(tree, FIXED_SOURCE_PATHS.skills, consumed)
  const mcps = readMcpEntries(tree.files, FIXED_SOURCE_PATHS.mcp)
  if (Object.hasOwn(tree.files, FIXED_SOURCE_PATHS.mcp))
    consumed.add(FIXED_SOURCE_PATHS.mcp)

  const agents: PluginAgentEntry[] = collectMarkdownDir(
    tree.files,
    FIXED_SOURCE_PATHS.agents,
    ['.md'],
    consumed,
  ).map(({ id, filename, content }) => ({ id, filename, content }))

  const rules: PluginRuleEntry[] = collectMarkdownDir(
    tree.files,
    FIXED_SOURCE_PATHS.rules,
    ['.md', '.mdc'],
    consumed,
  ).map(({ id, filename, content }) => ({ id, filename, content }))

  const privateDirMap = options?.privateDirMap ?? {}
  const platforms: Record<string, CoreTree> = {}
  const assets: CoreTree = { files: {}, modes: {} }
  for (const path of Object.keys(tree.files).sort()) {
    if (consumed.has(path)) continue
    const top = path.split('/')[0]
    if (path.includes('/') && Object.hasOwn(privateDirMap, top)) {
      const matchedTarget = privateDirMap[top]
      const rel = path.slice(top.length + 1)
      const entry = platforms[matchedTarget] ?? { files: {}, modes: {} }
      entry.files[rel] = tree.files[path]
      if (tree.modes?.[path]) {
        entry.modes = entry.modes ?? {}
        entry.modes[rel] = tree.modes[path]
      }
      platforms[matchedTarget] = entry
      consumed.add(path)
      continue
    }
    if (RESERVED_DOT_DIRS.has(top)) continue
    const dotMatch = PLATFORM_DIR_PATTERN.exec(top)
    if (dotMatch && path.includes('/')) {
      const matchedTarget = dotMatch[1]
      const rel = path.slice(top.length + 1)
      const entry = platforms[matchedTarget] ?? { files: {}, modes: {} }
      entry.files[rel] = tree.files[path]
      if (tree.modes?.[path]) {
        entry.modes = entry.modes ?? {}
        entry.modes[rel] = tree.modes[path]
      }
      platforms[matchedTarget] = entry
      consumed.add(path)
      continue
    }
    // Preserve shared non-dot plugin assets/scripts (e.g. bin/, scripts/, assets/, README.md)
    if (!top.startsWith('.')) {
      assets.files[path] = tree.files[path]
      if (tree.modes?.[path]) {
        assets.modes = assets.modes ?? {}
        assets.modes[path] = tree.modes[path]
      }
      consumed.add(path)
    }
  }

  const runtimeFiles = subtree(tree.files, '.agentweave-runtime')
  const runtimeModes = subtree(tree.modes, '.agentweave-runtime')

  return {
    config,
    meta,
    skills,
    mcps,
    agents,
    rules,
    platforms,
    ...(Object.keys(assets.files).length && {
      assets: {
        files: assets.files,
        ...(assets.modes && Object.keys(assets.modes).length
          ? { modes: assets.modes }
          : {}),
      },
    }),
    ...(Object.keys(runtimeFiles).length && {
      runtimeFiles: {
        files: runtimeFiles,
        ...(Object.keys(runtimeModes).length && { modes: runtimeModes }),
      },
    }),
  }
}

export function extractPluginSource(
  tree: CoreTree,
  sourcePlatform: string,
  spec?: TargetCompileSpec,
  options?: { privateDirMap?: Record<string, string> },
): PluginSource {
  const effectiveSpec =
    spec ??
    (sourcePlatform in BUILTIN_COMPILE_SPECS
      ? BUILTIN_COMPILE_SPECS[
          sourcePlatform as keyof typeof BUILTIN_COMPILE_SPECS
        ]
      : undefined)

  const privateDirMap = options?.privateDirMap ?? {}
  const hasExplicitPlatformDirs = Object.keys(tree.files).some((path) => {
    const top = path.split('/')[0]
    if (path.includes('/') && Object.hasOwn(privateDirMap, top)) return true
    return (
      !RESERVED_DOT_DIRS.has(top) &&
      PLATFORM_DIR_PATTERN.test(top) &&
      path.includes('/')
    )
  })
  const hasConfigFile = AGENTWEAVE_CONFIG_FILES.some((file) =>
    Object.hasOwn(tree.files, file),
  )
  const hasNativeOverlayManifest =
    Object.hasOwn(tree.files, '.claude-plugin/plugin.json') ||
    Object.hasOwn(tree.files, '.cursor-plugin/plugin.json') ||
    Object.hasOwn(tree.files, '.codex-plugin/plugin.json') ||
    Object.hasOwn(tree.files, 'mcp_config.json') ||
    Object.hasOwn(tree.files, 'rules/AGENTS.md')
  const hasCanonicalRules = Object.keys(tree.files).some(
    (path) =>
      path.startsWith('rules/') &&
      !path.slice('rules/'.length).includes('/') &&
      path.endsWith('.md') &&
      path !== 'rules/AGENTS.md',
  )
  if (
    Object.hasOwn(tree.files, 'plugin.json') &&
    (hasExplicitPlatformDirs ||
      hasConfigFile ||
      (hasCanonicalRules && !hasNativeOverlayManifest))
  ) {
    return readPluginSource(tree, { privateDirMap })
  }

  const config = resolveSourceConfig()
  const manifestCandidates = [
    ...(effectiveSpec ? [effectiveSpec.manifestPath] : []),
    'plugin.json',
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    '.cursor-plugin/plugin.json',
  ]
  let manifestPath: string | undefined
  let manifest: Record<string, unknown> | null = null
  for (const candidate of manifestCandidates) {
    const parsed = readJsonFile(tree.files, candidate)
    if (parsed) {
      manifestPath = candidate
      manifest = parsed
      break
    }
  }
  if (!manifest || !manifestPath) {
    throw new Error(`无法从 ${sourcePlatform} 插件中识别清单文件`)
  }

  const meta = extractMeta(manifest, 'plugin')
  const consumed = new Set<string>([manifestPath])
  if (
    manifestPath === 'plugin.json' &&
    Object.hasOwn(tree.files, '.codex-plugin/plugin.json')
  ) {
    consumed.add('.codex-plugin/plugin.json')
  }

  const skillDirs: string[] = []
  if (typeof manifest.skills === 'string') {
    skillDirs.push(manifest.skills.replace(/^\.\//u, '').replace(/\/$/u, ''))
  } else if (Array.isArray(manifest.skills)) {
    for (const item of manifest.skills) {
      if (typeof item === 'string') {
        skillDirs.push(item.replace(/^\.\//u, '').replace(/\/$/u, ''))
      }
    }
  } else {
    skillDirs.push('skills')
  }

  const skillMap = new Map<string, PluginSkillEntry>()
  for (const dir of skillDirs) {
    const directSkillPath = dir ? `${dir}/SKILL.md` : 'SKILL.md'
    if (Object.hasOwn(tree.files, directSkillPath)) {
      const id = posix.basename(dir)
      const files = subtree(tree.files, dir)
      const modes = subtree(tree.modes, dir)
      for (const rel of Object.keys(files)) consumed.add(`${dir}/${rel}`)
      skillMap.set(id, {
        id,
        files,
        ...(Object.keys(modes).length && { modes }),
      })
    } else {
      for (const entry of collectSkillsFromDir(tree, dir, consumed)) {
        skillMap.set(entry.id, entry)
      }
    }
  }
  const skills = [...skillMap.values()]

  const mcpCandidates = [
    ...(typeof manifest.mcpServers === 'string'
      ? [manifest.mcpServers.replace(/^\.\//u, '')]
      : []),
    ...(effectiveSpec ? [effectiveSpec.mcpPath] : []),
    'mcp.json',
    '.mcp.json',
    'mcp_config.json',
  ]
  const extraRootVars = effectiveSpec?.rootVariable
    ? [effectiveSpec.rootVariable]
    : []
  const mcpMap = new Map<string, PluginMcpEntry>()
  for (const candidate of mcpCandidates) {
    if (!Object.hasOwn(tree.files, candidate) || consumed.has(candidate))
      continue
    consumed.add(candidate)
    for (const entry of readMcpEntries(tree.files, candidate, extraRootVars)) {
      mcpMap.set(entry.id, entry)
    }
  }
  const mcps = [...mcpMap.values()]

  const agents: PluginAgentEntry[] = collectMarkdownDir(
    tree.files,
    'agents',
    ['.md'],
    consumed,
  ).map(({ id, filename, content }) => ({ id, filename, content }))

  const rules: PluginRuleEntry[] = []
  const platformExtras: CoreTree = { files: {}, modes: {} }

  for (const path of Object.keys(tree.files).sort()) {
    if (consumed.has(path) || !path.startsWith('rules/')) continue
    const rel = path.slice('rules/'.length)
    if (rel.includes('/')) continue
    if (rel.endsWith('.mdc')) {
      const content = decodeBase64(tree.files[path])
      const { frontmatter, body } = splitFrontmatter(content)
      const isAlwaysApply =
        frontmatter.alwaysApply === 'true' && !frontmatter.globs
      if (isAlwaysApply) {
        consumed.add(path)
        const id = rel.slice(0, -'.mdc'.length)
        const clean = frontmatter.description
          ? `---\ndescription: ${JSON.stringify(frontmatter.description)}\n---\n\n${body.trim()}\n`
          : `${body.trim()}\n`
        rules.push({ id, filename: `${id}.md`, content: clean })
      }
    } else if (rel.endsWith('.md')) {
      consumed.add(path)
      const id = rel.slice(0, -'.md'.length)
      rules.push({
        id: id === 'AGENTS' ? 'default' : id,
        filename: id === 'AGENTS' ? 'default.md' : rel,
        content: decodeBase64(tree.files[path]),
      })
    }
  }

  const runtimeFiles = subtree(tree.files, '.agentweave-runtime')
  const runtimeModes = subtree(tree.modes, '.agentweave-runtime')
  for (const rel of Object.keys(runtimeFiles)) {
    consumed.add(`.agentweave-runtime/${rel}`)
  }

  for (const path of Object.keys(tree.files).sort()) {
    if (consumed.has(path)) continue
    platformExtras.files[path] = tree.files[path]
    if (tree.modes?.[path]) {
      platformExtras.modes = platformExtras.modes ?? {}
      platformExtras.modes[path] = tree.modes[path]
    }
  }

  const platforms: Record<string, CoreTree> = {}
  if (Object.keys(platformExtras.files).length) {
    platforms[sourcePlatform] = platformExtras
  }

  return {
    config,
    meta,
    skills,
    mcps,
    agents,
    rules,
    platforms,
    ...(Object.keys(runtimeFiles).length && {
      runtimeFiles: {
        files: runtimeFiles,
        ...(Object.keys(runtimeModes).length && { modes: runtimeModes }),
      },
    }),
  }
}

export function serializePluginSource(source: PluginSource): CoreTree {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const { meta } = source

  const manifest: Record<string, unknown> = {
    name: meta.name,
    ...(meta.version && { version: meta.version }),
    ...(meta.description && { description: meta.description }),
    ...(meta.displayName && { displayName: meta.displayName }),
    ...(meta.author && { author: meta.author }),
    ...(meta.homepage && { homepage: meta.homepage }),
    ...(meta.repository && { repository: meta.repository }),
    ...(meta.license && { license: meta.license }),
    ...(meta.keywords && { keywords: meta.keywords }),
    ...(meta.logo && { logo: meta.logo }),
    ...(meta.category && { category: meta.category }),
    ...(meta.suggestedPrompts && { suggestedPrompts: meta.suggestedPrompts }),
    ...(meta.extra ?? {}),
  }
  files[FIXED_SOURCE_PATHS.manifest] = encodeJson(manifest)

  for (const skill of source.skills) {
    const prefix = `${FIXED_SOURCE_PATHS.skills}/${skill.id}/`
    for (const [rel, data] of Object.entries(skill.files)) {
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      modes[`${prefix}${rel}`] = mode
    }
  }

  if (source.mcps.length) {
    files[FIXED_SOURCE_PATHS.mcp] = encodeJson({
      mcpServers: Object.fromEntries(
        source.mcps.map((entry) => [entry.id, entry.config]),
      ),
    })
  }

  for (const agent of source.agents) {
    files[`${FIXED_SOURCE_PATHS.agents}/${agent.filename}`] = encodeBase64(
      agent.content,
    )
  }

  for (const rule of source.rules) {
    files[`${FIXED_SOURCE_PATHS.rules}/${rule.filename}`] = encodeBase64(
      rule.content,
    )
  }

  for (const [targetId, extra] of Object.entries(source.platforms)) {
    const folder = platformFolderFor(targetId)
    for (const [rel, data] of Object.entries(extra.files)) {
      files[`${folder}/${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(extra.modes ?? {})) {
      modes[`${folder}/${rel}`] = mode
    }
  }

  if (source.assets) {
    for (const [rel, data] of Object.entries(source.assets.files)) {
      if (!Object.hasOwn(files, rel)) files[rel] = data
    }
    for (const [rel, mode] of Object.entries(source.assets.modes ?? {})) {
      if (!Object.hasOwn(modes, rel)) modes[rel] = mode
    }
  }

  if (source.runtimeFiles) {
    for (const [rel, data] of Object.entries(source.runtimeFiles.files)) {
      files[`.agentweave-runtime/${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(source.runtimeFiles.modes ?? {})) {
      modes[`.agentweave-runtime/${rel}`] = mode
    }
  }

  return Object.keys(modes).length ? { files, modes } : { files }
}

export function isBuiltinTargetId(
  id: string,
): id is (typeof BUILTIN_TARGET_IDS)[number] {
  return (BUILTIN_TARGET_IDS as readonly string[]).includes(id)
}
