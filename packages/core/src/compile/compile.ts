import { checkPluginData } from './plugin-data.js'
import { deepMergeRecords } from '../adapter.js'
import { encodeStandardMcpForVariant } from '../mcp-encode.js'
import {
  compileAgentForTarget,
  compileAgentToCodexToml,
  compileHooksForTarget,
  decodeBase64,
  encodeBase64,
  encodeJson,
  toAntigravityRule,
  toCursorRuleMdc,
} from '../source/source.js'
import type {
  CompileOptions,
  CompileResult,
  CoreTree,
  PluginMeta,
  PluginSource,
  TargetCompileSpec,
} from '../types.js'

export class EmptyTargetPluginError extends Error {
  readonly targetId: string
  readonly targetName: string
  readonly warnings: string[]

  constructor(
    targetId: string,
    targetName: string,
    message?: string,
    warnings: string[] = [],
  ) {
    super(message ?? '插件中没有目标可用的组件')
    this.name = 'EmptyTargetPluginError'
    this.targetId = targetId
    this.targetName = targetName
    this.warnings = [...warnings]
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function defaultEncodeServer(
  id: string,
  rawConfig: Record<string, unknown>,
  target: TargetCompileSpec,
): Record<string, unknown> {
  return encodeStandardMcpForVariant(id, rawConfig, target.mcpVariant, {
    rootVariable: target.rootVariable,
    dataVariable: target.dataVariable,
    portableMcpTypes: target.portableMcpTypes,
    targetId: target.id,
  })
}

function authorName(author: PluginMeta['author']): string | undefined {
  if (!author) return undefined
  return typeof author === 'string' ? author : author.name
}

function buildTargetManifest(
  source: PluginSource,
  target: TargetCompileSpec,
  codexHooksRef?: string,
): Record<string, unknown> {
  const { meta } = source
  const base: Record<string, unknown> = {
    ...(target.manifestSchema && { $schema: target.manifestSchema }),
    name: meta.name,
    version: meta.version ?? '1.0.0',
    description: meta.description ?? meta.name,
    ...(meta.displayName && { displayName: meta.displayName }),
    ...(meta.author && { author: meta.author }),
    ...(meta.homepage && { homepage: meta.homepage }),
    ...(meta.repository && { repository: meta.repository }),
    ...(meta.license && { license: meta.license }),
    ...(meta.keywords && { keywords: meta.keywords }),
    ...(meta.logo && { logo: meta.logo }),
    ...(meta.suggestedPrompts &&
      target.id !== 'codex' &&
      target.id !== 'claude' &&
      target.id !== 'cursor' && {
        suggestedPrompts: meta.suggestedPrompts,
      }),
    ...(meta.extra ?? {}),
  }

  // Clean standard protocol -> target-specific manifest conventions
  if (target.id === 'codex') {
    const existingExtensions = isRecord(base.extensions)
      ? { ...base.extensions }
      : {}
    const existingOpenAi = isRecord(existingExtensions['com.openai'])
      ? { ...existingExtensions['com.openai'] }
      : {}
    const topInterface = isRecord(base.interface) ? base.interface : undefined
    const hasUiFields = Boolean(
      meta.displayName ||
      meta.category ||
      meta.suggestedPrompts?.length ||
      topInterface ||
      isRecord(existingOpenAi.interface),
    )
    if (hasUiFields) {
      const existingInterface = {
        ...(topInterface ?? {}),
        ...(isRecord(existingOpenAi.interface) ? existingOpenAi.interface : {}),
      }
      const devName = authorName(meta.author)
      existingOpenAi.interface = {
        ...(meta.displayName && { displayName: meta.displayName }),
        ...(meta.description && { shortDescription: meta.description }),
        ...(devName && { developerName: devName }),
        ...(meta.category && { category: meta.category }),
        ...(meta.suggestedPrompts?.length && {
          defaultPrompt: meta.suggestedPrompts,
        }),
        ...existingInterface,
      }
    }
    if (codexHooksRef && existingOpenAi.hooks === undefined) {
      existingOpenAi.hooks = codexHooksRef
    }
    if (Object.keys(existingOpenAi).length) {
      base.extensions = {
        ...existingExtensions,
        'com.openai': existingOpenAi,
      }
    }
    delete base.interface
    delete base.suggestedPrompts
    delete base.category
  } else if (target.id === 'cursor') {
    if (source.skills.length && base.skills === undefined) {
      base.skills = './skills/'
    }
  }

  if (!target.allowedManifestFields) return base
  const allowed = new Set(target.allowedManifestFields)
  const filtered: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(base)) {
    if (allowed.has(key)) filtered[key] = value
  }
  return filtered
}

function containsHooks(tree?: CoreTree): boolean {
  if (!tree) return false
  return Object.keys(tree.files).some(
    (path) => path === 'hooks.json' || path.startsWith('hooks/'),
  )
}

export function compilePlugin(
  source: PluginSource,
  target: TargetCompileSpec,
  options?: CompileOptions,
): CompileResult {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const warnings: string[] = [...(source.warnings ?? [])]

  // 1. Skills
  for (const skill of source.skills) {
    const prefix = `skills/${skill.id}/`
    for (const [rel, data] of Object.entries(skill.files)) {
      if (rel === 'agents/openai.yaml' && target.id !== 'codex') continue
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      if (rel === 'agents/openai.yaml' && target.id !== 'codex') continue
      modes[`${prefix}${rel}`] = mode
    }
  }

  // 2. MCP servers
  const encodedServers: [string, Record<string, unknown>][] = []
  for (const server of source.mcps) {
    try {
      if (options?.encodeServer) {
        const result = options.encodeServer({
          id: server.id,
          config: server.config,
          target,
          warnings,
        })
        encodedServers.push([server.id, result.config])
        if (result.runtimeFiles) {
          for (const [rel, data] of Object.entries(result.runtimeFiles.files)) {
            files[`.agentweave-runtime/${rel}`] = data
          }
          for (const [rel, mode] of Object.entries(
            result.runtimeFiles.modes ?? {},
          )) {
            modes[`.agentweave-runtime/${rel}`] = mode
          }
        }
      } else {
        encodedServers.push([
          server.id,
          defaultEncodeServer(server.id, server.config, target),
        ])
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      warnings.push(
        `${source.meta.name} / MCP ${server.id} → ${target.name}：${message}`,
      )
    }
  }

  if (source.runtimeFiles) {
    for (const [rel, data] of Object.entries(source.runtimeFiles.files)) {
      if (!Object.hasOwn(files, `.agentweave-runtime/${rel}`)) {
        files[`.agentweave-runtime/${rel}`] = data
      }
    }
    for (const [rel, mode] of Object.entries(source.runtimeFiles.modes ?? {})) {
      if (!Object.hasOwn(modes, `.agentweave-runtime/${rel}`)) {
        modes[`.agentweave-runtime/${rel}`] = mode
      }
    }
  }

  if (encodedServers.length) {
    const mcpDoc: Record<string, unknown> = {
      ...(target.mcpSchema && { $schema: target.mcpSchema }),
      mcpServers: Object.fromEntries(encodedServers),
    }
    files[target.mcpPath] = encodeJson(mcpDoc)
  }

  // 3. Agents (subagents with cross-platform frontmatter translation)
  if (source.agents.length) {
    if (target.supportsAgents) {
      if (target.agentFormat === 'codex-toml') {
        for (const agent of source.agents) {
          files[`codex-agents/${agent.id}.toml`] = encodeBase64(
            compileAgentToCodexToml(agent, source.meta.name),
          )
        }
      } else {
        for (const agent of source.agents) {
          files[`agents/${agent.filename}`] = encodeBase64(
            compileAgentForTarget(agent, target.id),
          )
        }
      }
    } else {
      warnings.push(
        `${source.meta.name} → ${target.name}：该平台不支持插件子智能体，已跳过 ${source.agents.length} 项`,
      )
    }
  }

  // 4. Rules (portable always-on + conditional frontmatter + legacy Cursor directive)
  if (source.rules.length) {
    if (target.rulesFormat === 'cursor-mdc') {
      for (const rule of source.rules) {
        files[`rules/${rule.id}.mdc`] = encodeBase64(
          toCursorRuleMdc(rule.content, rule.id),
        )
      }
    } else if (target.rulesFormat === 'antigravity') {
      const alwaysOnBodies: string[] = []
      for (const rule of source.rules) {
        const compiledRule = toAntigravityRule(rule.content, rule.id)
        if (compiledRule.kind === 'named') {
          files[compiledRule.filename] = encodeBase64(compiledRule.content)
        } else if (compiledRule.body) {
          alwaysOnBodies.push(compiledRule.body)
        }
      }
      if (alwaysOnBodies.length) {
        files['rules/AGENTS.md'] = encodeBase64(
          `${alwaysOnBodies.join('\n\n')}\n`,
        )
      }
    } else if (!source.config.rules.fallbackToInstructions) {
      warnings.push(
        `${source.meta.name} → ${target.name}：该平台不支持插件级规则，构建产物不会包含 rules（${source.rules.map((r) => r.filename).join('、')}）`,
      )
    }
  }

  // 4.5. Portable runtime lifecycle hooks (`hooks.json`)
  const hookWarnings: string[] = []
  let compiledHooksPath: string | undefined
  if (source.hooks && Object.keys(source.hooks.hooks).length) {
    const compiledHooks = compileHooksForTarget(
      source.hooks,
      target,
      source.meta.name,
      hookWarnings,
    )
    if (compiledHooks) {
      files[compiledHooks.path] = encodeBase64(compiledHooks.content)
      compiledHooksPath = compiledHooks.path
    }
  }

  // 5. Shared plugin assets/scripts (e.g. bin/, scripts/, assets/)
  if (source.assets) {
    for (const [rel, data] of Object.entries(source.assets.files)) {
      if (!Object.hasOwn(files, rel)) files[rel] = data
    }
    for (const [rel, mode] of Object.entries(source.assets.modes ?? {})) {
      if (!Object.hasOwn(modes, rel)) modes[rel] = mode
    }
  }

  // 6. Manifest (written before platform overrides so an explicit override in .<targetId>/ can customize it)
  const rawOverlay = source.platforms[target.id]
  const platformOverlay =
    rawOverlay && options?.transformOverlay
      ? options.transformOverlay(rawOverlay, source, target)
      : rawOverlay
  const codexHooksRel = target.hooksPath ?? 'hooks/hooks.json'
  const codexHooksRef =
    target.id === 'codex' &&
    (compiledHooksPath ||
      Object.hasOwn(platformOverlay?.files ?? {}, codexHooksRel))
      ? `./${(compiledHooksPath ?? codexHooksRel).replace(/^\.\//u, '')}`
      : undefined
  const baseManifest = buildTargetManifest(source, target, codexHooksRef)
  files[target.manifestPath] = encodeJson(baseManifest)

  // 7. Platform-specific files (hooks & 私货)
  if (platformOverlay) {
    for (const [rel, data] of Object.entries(platformOverlay.files)) {
      if (rel === target.manifestPath && target.mergeManifest !== false) {
        try {
          const override = JSON.parse(decodeBase64(data)) as unknown
          if (isRecord(override)) {
            files[rel] = encodeJson(deepMergeRecords(baseManifest, override))
            continue
          }
        } catch {
          // Fall through to verbatim write when override is not a JSON object.
        }
      }
      files[rel] = data
    }
    for (const [rel, mode] of Object.entries(platformOverlay.modes ?? {})) {
      modes[rel] = mode
    }
    if (containsHooks(platformOverlay)) {
      warnings.push(
        `${source.meta.name} 含有 ${target.name} 原生 hooks，启用后会由 ${target.name} 执行`,
      )
    }
  } else if (!compiledHooksPath) {
    const otherHookPlatforms = Object.entries(source.platforms)
      .filter(([id, tree]) => id !== target.id && containsHooks(tree))
      .map(([id]) => id)
    if (otherHookPlatforms.length) {
      warnings.push(
        `${source.meta.name} → ${target.name}：未提供 ${target.privateDir ?? `.${target.id}`}/ hooks（仅存在 ${otherHookPlatforms.map((id) => `.${id}/`).join('、')}）`,
      )
    }
  }

  if (
    !compiledHooksPath ||
    !Object.hasOwn(platformOverlay?.files ?? {}, compiledHooksPath)
  ) {
    warnings.push(...hookWarnings)
  }
  checkPluginData({ files }, target, source.meta.name, warnings)

  const nonManifestCount = Object.keys(files).filter(
    (path) => path !== target.manifestPath,
  ).length
  if (nonManifestCount === 0) {
    throw new EmptyTargetPluginError(
      target.id,
      target.name,
      source.rules.length && target.rulesFormat === 'none'
        ? `${source.meta.name} → ${target.name}：该平台不支持插件级规则，且插件不含其他可用组件，已跳过`
        : '插件中没有目标可用的组件',
      warnings,
    )
  }

  return {
    tree: Object.keys(modes).length ? { files, modes } : { files },
    warnings,
  }
}
