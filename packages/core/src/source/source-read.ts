import { COMPOSITION_LOCK_FILE } from '@agentweave/protocol'
import { resolveRulesConfig } from '../config-resolve.js'
import {
  AGENTWEAVE_CONFIG_FILES,
  AGENTWEAVE_LOCAL_CONFIG_FILES,
  BUILD_MANIFEST_FILE,
  FIXED_SOURCE_PATHS,
  resolveSourceConfig,
} from '../config.js'
import {
  PLATFORM_DIR_PATTERN,
  RESERVED_DOT_DIRS,
  collectMarkdownDir,
  collectSkillsFromDir,
  decodeBase64,
  extractMeta,
  parseStandardHooks,
  readJsonFile,
  readMcpEntries,
  splitFrontmatter,
  subtree,
} from './source-common.js'
import type {
  CoreTree,
  PluginAgentEntry,
  PluginRuleEntry,
  PluginSource,
  SourceConfigInput,
} from '../types.js'

export { extractPluginSource } from './source-extract.js'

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
  if (
    options?.config?.rules === undefined &&
    Object.hasOwn(tree.files, 'agentweave.config.json')
  ) {
    const embedded = readJsonFile(tree.files, 'agentweave.config.json')
    config.rules = resolveRulesConfig(embedded?.rules)
  }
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
    COMPOSITION_LOCK_FILE,
    ...AGENTWEAVE_CONFIG_FILES,
    ...AGENTWEAVE_LOCAL_CONFIG_FILES,
  ])

  const warnings: string[] = []
  const skills = collectSkillsFromDir(tree, FIXED_SOURCE_PATHS.skills, consumed)
  for (const path of Object.keys(tree.files).sort()) {
    if (
      !consumed.has(path) &&
      path.startsWith(`${FIXED_SOURCE_PATHS.skills}/`)
    ) {
      consumed.add(path)
      warnings.push(
        `已忽略 skills/ 下的游离文件：${path}（技能必须位于包含 SKILL.md 的子目录中）`,
      )
    }
  }
  const mcps = readMcpEntries(tree.files, FIXED_SOURCE_PATHS.mcp)
  if (Object.hasOwn(tree.files, FIXED_SOURCE_PATHS.mcp))
    consumed.add(FIXED_SOURCE_PATHS.mcp)

  const agents: PluginAgentEntry[] = collectMarkdownDir(
    tree.files,
    FIXED_SOURCE_PATHS.agents,
    ['.md'],
    consumed,
  ).map(({ id, filename, content }) => ({ id, filename, content }))
  for (const path of Object.keys(tree.files).sort()) {
    if (
      !consumed.has(path) &&
      path.startsWith(`${FIXED_SOURCE_PATHS.agents}/`)
    ) {
      consumed.add(path)
      warnings.push(
        `已忽略 agents/ 下的不合规文件：${path}（agents/ 仅支持单层 .md 文件）`,
      )
    }
  }

  const rules: PluginRuleEntry[] = []
  const rulesPrefix = `${FIXED_SOURCE_PATHS.rules}/`
  for (const path of Object.keys(tree.files).sort()) {
    if (consumed.has(path) || !path.startsWith(rulesPrefix)) continue
    consumed.add(path)
    const rel = path.slice(rulesPrefix.length)
    if (rel.includes('/')) {
      warnings.push(
        `已忽略 rules/ 下的子目录文件：${path}（标准 rules/ 仅支持单层 .md 文件；平台专属规则请放入 .cursor/rules/ 等平台目录）`,
      )
      continue
    }
    if (!rel.endsWith('.md')) {
      if (rel.endsWith('.mdc')) {
        warnings.push(
          `已忽略 rules/ 下的 Cursor 专属格式文件：${path}（请改为单层 .md 并使用 <!-- agentweave:cursor ... --> 注释指令，或移至 .cursor/rules/）`,
        )
      } else {
        warnings.push(
          `已忽略 rules/ 下的非 .md 文件：${path}（标准 rules/ 仅支持单层 .md 文件）`,
        )
      }
      continue
    }
    const content = decodeBase64(tree.files[path])
    const { frontmatter } = splitFrontmatter(content)
    if (
      frontmatter.alwaysApply !== undefined &&
      frontmatter.alwaysApply !== 'true' &&
      frontmatter.alwaysApply !== 'false'
    ) {
      warnings.push(
        `已忽略 frontmatter 中 alwaysApply 值无效的规则文件：${path}（alwaysApply 仅支持 true 或 false）`,
      )
      continue
    }
    rules.push({
      id: rel.slice(0, -'.md'.length),
      filename: rel,
      content,
    })
  }

  let hooks: PluginSource['hooks']
  if (Object.hasOwn(tree.files, FIXED_SOURCE_PATHS.hooks)) {
    consumed.add(FIXED_SOURCE_PATHS.hooks)
    try {
      const hooksDoc = readJsonFile(tree.files, FIXED_SOURCE_PATHS.hooks)
      if (hooksDoc) {
        hooks = parseStandardHooks(hooksDoc, warnings)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warnings.push(`已忽略无效的 ${FIXED_SOURCE_PATHS.hooks}：${msg}`)
    }
  }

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
    ...(hooks && { hooks }),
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
    ...(warnings.length && { warnings }),
  }
}
