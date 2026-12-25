import {
  AGENTWEAVE_CONFIG_FILES,
  BUILTIN_COMPILE_SPECS,
  RESERVED_DOT_DIRS,
  checkPluginData,
  compilePlugin,
  compileSpecFromExternal,
  extractPluginSource,
  type PluginSource,
  type TargetCompileSpec,
} from '@agentweave/core'
import type { ExternalPluginSpec, Resource } from '@agentweave/protocol'
import { errorMessage } from '../../errors.js'
import { rulesFallbackEnabled } from '../../central/plugin/rules-config.js'
import {
  nativeManifests,
  pluginFromFiles,
} from '../../central/plugin/plugin.js'
import { checkName } from '../files.js'
import { relocateServer, runtimeTree } from './plugin-runtime.js'
import { encodeServer } from '../mcp/mcp-format.js'
import type { NativePluginKind, NativeTarget, Tree } from '../types.js'

type ConvertPluginLocation =
  | { kind: NativePluginKind }
  | { kind: 'custom'; spec: ExternalPluginSpec }

export function packagePayload(resource: Resource): Tree {
  return { files: resource.files ?? {}, modes: resource.modes ?? {} }
}

function isCoreMultiPlatformSource(
  files: Tree['files'] | undefined,
  privateDir?: string,
): boolean {
  if (!files) return false
  if (AGENTWEAVE_CONFIG_FILES.some((file) => Object.hasOwn(files, file)))
    return true
  if (
    Object.hasOwn(files, '.codex-plugin/plugin.json') ||
    Object.hasOwn(files, '.claude-plugin/plugin.json') ||
    Object.hasOwn(files, '.cursor-plugin/plugin.json') ||
    Object.hasOwn(files, '.antigravity-plugin/plugin.json')
  ) {
    return false
  }
  return Object.keys(files).some((path) => {
    if (/^agents\/[^/]+\.md$/u.test(path)) return true
    if (path.startsWith('rules/') || path === 'hooks.json') return true
    const top = path.split('/')[0]
    if (privateDir && path.includes('/') && top === privateDir) return true
    return (
      path.includes('/') &&
      !RESERVED_DOT_DIRS.has(top) &&
      /^\.[a-z0-9][a-z0-9_-]{0,63}$/.test(top)
    )
  })
}

function targetCompileSpecFor(
  target: Pick<NativeTarget, 'id' | 'name'> & { plugin: ConvertPluginLocation },
): TargetCompileSpec {
  if (target.plugin.kind === 'custom') {
    return compileSpecFromExternal({
      id: target.id,
      name: target.name,
      pluginSpec: target.plugin.spec,
    })
  }
  return BUILTIN_COMPILE_SPECS[target.plugin.kind]
}

function buildFallbackSource(resource: Resource): PluginSource {
  const skills = (resource.components ?? [])
    .filter(
      (item) =>
        item.kind === 'skill' &&
        item.files &&
        Object.hasOwn(item.files, 'SKILL.md'),
    )
    .map((item) => ({
      id: checkName(item.id),
      files: item.files!,
      ...(item.modes && { modes: item.modes }),
    }))
  const mcps = (resource.components ?? [])
    .filter((item) => item.kind === 'mcp' && item.config)
    .map((item) => ({
      id: checkName(item.id),
      config: item.config!,
    }))
  return {
    config: {
      outDir: '.',
      targets: ['codex', 'claude', 'cursor', 'antigravity'],
      explicitTargets: false,
      marketplace: { enabled: true },
      explicitMarketplace: false,
      rules: { fallbackToInstructions: true },
      copy: [],
      exclude: [],
      imports: [],
      adapters: [],
    },
    meta: {
      id: checkName(resource.id),
      name: checkName(resource.id),
      description: resource.name,
    },
    skills,
    mcps,
    agents: [],
    rules: [],
    platforms: {},
  }
}

export function convertPlugin(
  resource: Resource,
  target: Pick<NativeTarget, 'id' | 'name'> & {
    plugin?: ConvertPluginLocation
  },
  warnings: string[],
): Tree {
  if (!target.plugin) throw new Error(`${target.name} 不支持此插件格式`)
  const pluginLocation = target.plugin
  const format = pluginLocation.kind
  const targetPrivateDir =
    pluginLocation.kind === 'custom'
      ? pluginLocation.spec.privateDir
      : undefined
  const multiPlatformSource = isCoreMultiPlatformSource(
    resource.files,
    targetPrivateDir,
  )
  const hasPortableAgentPluginSchema = (() => {
    const raw = resource.files?.['plugin.json']
    if (!raw) return false
    try {
      const parsed = JSON.parse(
        Buffer.from(raw, 'base64')
          .toString('utf8')
          .replace(/^\uFEFF/, ''),
      ) as { $schema?: unknown }
      return (
        typeof parsed.$schema === 'string' &&
        /^https:\/\/agent-plugins\.org\/schemas\/[^/]+\/plugin\.schema\.json$/.test(
          parsed.$schema,
        )
      )
    } catch {
      return false
    }
  })()
  const hasAgentWeaveConfig = Boolean(
    resource.files &&
    AGENTWEAVE_CONFIG_FILES.some((file) =>
      Object.hasOwn(resource.files!, file),
    ),
  )
  const hasTargetNativeManifest =
    format !== 'custom' &&
    format !== 'antigravity' &&
    !hasAgentWeaveConfig &&
    Boolean(
      resource.files &&
      nativeManifests[format].some((path) =>
        Object.hasOwn(resource.files!, path),
      ),
    )
  if (
    format !== 'custom' &&
    (resource.format === format ||
      hasTargetNativeManifest ||
      (!multiPlatformSource &&
        format === 'codex' &&
        resource.format === 'portable' &&
        hasPortableAgentPluginSchema))
  ) {
    const nativePlugin = resource.files
      ? pluginFromFiles(resource.files, resource.modes, format)
      : null
    if (!nativePlugin) throw new Error('原始插件清单无效')
    const missing = (nativePlugin.components ?? []).some((item) => {
      try {
        relocateServer(resource, item, 'plugin-root')
        return false
      } catch (error) {
        warnings.push(
          resource.name + ' / ' + item.name + '：' + errorMessage(error),
        )
        return true
      }
    })
    if (nativePlugin.unsupported?.includes('hooks'))
      warnings.push(
        `${resource.name} 含有原生 hooks，启用后会由 ${target.name} 执行`,
      )
    if (!missing) {
      const payload = packagePayload(resource)
      checkPluginData(
        payload,
        BUILTIN_COMPILE_SPECS[format],
        resource.name,
        warnings,
      )
      return payload
    }
  }

  const targetSpec = targetCompileSpecFor({
    id: target.id,
    name: target.name,
    plugin: pluginLocation,
  })
  const sourcePlatform =
    resource.format && resource.format !== 'portable'
      ? resource.format
      : 'codex'

  let source: PluginSource
  const privateDirMap = targetPrivateDir
    ? { [targetPrivateDir]: target.id }
    : undefined
  if (resource.files && Object.keys(resource.files).length) {
    try {
      source = extractPluginSource(
        { files: resource.files, modes: resource.modes },
        sourcePlatform,
        undefined,
        privateDirMap ? { privateDirMap } : undefined,
      )
      if (source.rules.length) {
        source.config.rules.fallbackToInstructions = rulesFallbackEnabled(
          resource.files,
        )
      }
      source.meta.id = checkName(resource.id)
      source.meta.name = checkName(resource.id)
    } catch {
      source = buildFallbackSource(resource)
    }
  } else {
    source = buildFallbackSource(resource)
  }

  // Keep decoded MCP components authoritative when available on the resource.
  const componentMap = new Map<string, Resource>()
  for (const item of resource.components ?? []) {
    if (item.kind === 'mcp') componentMap.set(item.id, item)
  }
  if (componentMap.size) {
    source.mcps = [...componentMap.values()].map((item) => ({
      id: checkName(item.id),
      config: item.config ?? {},
    }))
  }

  // Check unsupported components that are NOT handled by agents/rules/target overlay.
  const unsupported = new Set(resource.unsupported ?? [])
  if (source.agents.length && targetSpec.supportsAgents)
    unsupported.delete('agents')
  if (source.rules.length && targetSpec.rulesFormat !== 'none')
    unsupported.delete('rules')
  const hasTargetHooks = Boolean(
    (source.hooks &&
      Object.keys(source.hooks.hooks).length &&
      targetSpec.hooksFormat !== 'none') ||
    (source.platforms[targetSpec.id] &&
      Object.keys(source.platforms[targetSpec.id].files).some(
        (p) => p === 'hooks.json' || p.startsWith('hooks/'),
      )),
  )
  if (hasTargetHooks) unsupported.delete('hooks')
  for (const item of resource.components ?? []) {
    if (item.kind !== 'skill' && item.kind !== 'mcp') {
      unsupported.add(item.kind === 'instructions' ? 'AGENTS.md' : item.kind)
    }
  }

  const nativeFiles = new Set<string>()
  for (const skill of source.skills) {
    for (const rel of Object.keys(skill.files)) {
      if (rel === 'agents/openai.yaml' && targetSpec.id !== 'codex') continue
      nativeFiles.add(`skills/${skill.id}/${rel}`)
    }
  }
  for (const rel of Object.keys(source.assets?.files ?? {})) {
    nativeFiles.add(rel)
  }
  for (const rel of Object.keys(source.platforms[targetSpec.id]?.files ?? {})) {
    nativeFiles.add(rel)
  }

  const compiled = compilePlugin(source, targetSpec, {
    encodeServer: ({ id, config, target: spec, warnings: compileWarnings }) => {
      const item: Resource = componentMap.get(id) ?? {
        kind: 'mcp',
        id,
        name: id,
        config,
      }
      const variant = ['claude', 'antigravity'].includes(spec.mcpVariant)
        ? spec.mcpVariant
        : spec.mcpVariant === 'codex'
          ? 'standard'
          : spec.mcpVariant
      const resolved: Resource = relocateServer(
        resource,
        item,
        spec.rootVariable && `${spec.rootVariable}/.agentweave-runtime`,
        spec.rootVariable
          ? { nativeRootVariable: spec.rootVariable, nativeFiles }
          : undefined,
      )
      const encoded = encodeServer(
        resolved,
        { id: target.id, name: target.name, mcp: { variant } },
        {},
        compileWarnings,
        {
          rootVariable: spec.rootVariable,
          ...(spec.dataVariable && { dataVariable: spec.dataVariable }),
          disabledField: spec.portableMcpTypes ? 'enabled' : 'disabled',
        },
      )
      if (spec.portableMcpTypes) {
        if (item.config?.type === 'sse')
          throw new Error('便携插件格式无法表达 SSE')
        encoded.type = item.config?.url ? 'streamable-http' : 'stdio'
        if (
          spec.mcpVariant === 'codex' &&
          !item.config?.url &&
          Array.isArray(resolved.config?.envVars) &&
          resolved.config.envVars.length
        ) {
          encoded.envVars = resolved.config.envVars
        }
      }
      if (resolved !== item) {
        const runtime = runtimeTree(resource)
        return {
          config: encoded,
          runtimeFiles: {
            files: runtime.files,
            modes: resource.modes,
          },
        }
      }
      return { config: encoded }
    },
  })

  warnings.push(...compiled.warnings)
  if (unsupported.size && !multiPlatformSource) {
    warnings.push(
      `${resource.name} → ${target.name}：无法随插件转换 ${[...unsupported].join('、')}`,
    )
  }

  return {
    files: compiled.tree.files,
    modes: compiled.tree.modes ?? {},
  }
}
