import { posix } from 'node:path'
import { AGENTWEAVE_CONFIG_FILES, resolveSourceConfig } from '../config.js'
import { BUILTIN_COMPILE_SPECS } from '../compile/targets.js'
import {
  PLATFORM_DIR_PATTERN,
  RESERVED_DOT_DIRS,
  collectMarkdownDir,
  collectSkillsFromDir,
  decodeBase64,
  extractMeta,
  formatCursorRuleDirective,
  readJsonFile,
  readMcpEntries,
  splitFrontmatter,
  subtree,
} from './source-common.js'
import { readPluginSource } from './source-read.js'
import type {
  CoreTree,
  PluginAgentEntry,
  PluginMcpEntry,
  PluginRuleEntry,
  PluginSkillEntry,
  PluginSource,
  TargetCompileSpec,
} from '../types.js'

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
      consumed.add(path)
      const content = decodeBase64(tree.files[path])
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
        const directive = formatCursorRuleDirective({
          ...(frontmatter.description && {
            description: frontmatter.description,
          }),
          ...(frontmatter.globs && { globs: frontmatter.globs }),
          ...(alwaysApply !== undefined && { alwaysApply }),
        })
        const restored = trimmedBody
          ? `${directive}\n\n${trimmedBody}\n`
          : `${directive}\n`
        rules.push({ id, filename: `${id}.md`, content: restored })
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
