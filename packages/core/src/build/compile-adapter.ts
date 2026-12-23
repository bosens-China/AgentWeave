import { ADAPTER_CORE_HELPERS, type UnifiedAdapter } from '../adapter.js'
import { EmptyTargetPluginError, compilePlugin } from '../compile/compile.js'
import { buildEncodedMcpEntries } from '../compile/install-plan.js'
import {
  compileSpecFromExternal,
  resolveCompileSpec,
} from '../compile/targets.js'
import { encodeJson } from '../source/source.js'
import type {
  BuildTargetPlugin,
  CompileOptions,
  CompileResult,
  PluginSource,
  TargetCompileSpec,
} from '../types.js'

function compileUnpackAdapter(
  source: PluginSource,
  adapter: UnifiedAdapter,
): CompileResult {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const warnings: string[] = [...(source.warnings ?? [])]

  for (const skill of source.skills) {
    const prefix = `skills/${skill.id}/`
    for (const [rel, data] of Object.entries(skill.files)) {
      if (rel === 'agents/openai.yaml' && adapter.id !== 'codex') continue
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      if (rel === 'agents/openai.yaml' && adapter.id !== 'codex') continue
      modes[`${prefix}${rel}`] = mode
    }
  }

  if (source.mcps.length && adapter.mcp) {
    const encoded = buildEncodedMcpEntries(
      source,
      adapter.mcp.variant ?? 'standard',
      adapter.id,
      warnings,
      adapter.name,
    )
    if (Object.keys(encoded).length) {
      files['mcp.json'] = encodeJson({
        [adapter.mcp.key ?? 'mcpServers']: encoded,
      })
    }
  }

  const overlay = source.platforms[adapter.id]
  if (overlay) {
    for (const [rel, data] of Object.entries(overlay.files)) {
      files[rel] = data
    }
    for (const [rel, mode] of Object.entries(overlay.modes ?? {})) {
      modes[rel] = mode
    }
  }

  if (!Object.keys(files).length) {
    throw new EmptyTargetPluginError(
      adapter.id,
      adapter.name,
      `${adapter.name} 没有可构建的 Skills 或 MCP 组件`,
      warnings,
    )
  }
  return {
    tree: Object.keys(modes).length ? { files, modes } : { files },
    warnings,
  }
}

export async function compileForAdapter(
  targetId: string,
  source: PluginSource,
  customAdapters: Map<string, BuildTargetPlugin>,
  extraSpecs: Record<string, TargetCompileSpec>,
  compileOptions?: CompileOptions,
): Promise<CompileResult> {
  const plugin = customAdapters.get(targetId)
  if (plugin) {
    const derivedSpec =
      'pluginSpec' in plugin && plugin.pluginSpec
        ? compileSpecFromExternal({
            id: plugin.id,
            name: plugin.name,
            privateDir: plugin.privateDir,
            pluginSpec: plugin.pluginSpec,
          })
        : 'manifestPath' in plugin
          ? plugin
          : undefined
    const applyTransform = async (
      spec: TargetCompileSpec,
    ): Promise<CompileResult> => {
      if ('transformOverlay' in plugin && plugin.transformOverlay) {
        const rawOverlay = source.platforms[spec.id]
        const transformed = rawOverlay
          ? await plugin.transformOverlay(rawOverlay, source, spec)
          : undefined
        const nextSource = transformed
          ? {
              ...source,
              platforms: { ...source.platforms, [spec.id]: transformed },
            }
          : source
        return compilePlugin(nextSource, spec, compileOptions)
      }
      return compilePlugin(source, spec, compileOptions)
    }
    if ('compile' in plugin && typeof plugin.compile === 'function') {
      const fallbackSpec: TargetCompileSpec = {
        id: plugin.id,
        name: plugin.name,
        manifestPath: 'plugin.json',
        mcpPath: 'mcp.json',
        mcpVariant: 'standard',
        supportsAgents: true,
        rulesFormat: 'none',
        hooksFormat: 'none',
        ...('privateDir' in plugin && plugin.privateDir
          ? { privateDir: plugin.privateDir }
          : {}),
      }
      return plugin.compile(source, {
        spec: derivedSpec,
        compileDefault: (specOverride) =>
          compilePlugin(
            source,
            specOverride ?? derivedSpec ?? extraSpecs[targetId] ?? fallbackSpec,
            compileOptions,
          ),
        helpers: ADAPTER_CORE_HELPERS,
      })
    }
    if (derivedSpec) {
      return applyTransform(derivedSpec)
    }
    return compileUnpackAdapter(source, plugin as UnifiedAdapter)
  }
  const spec = resolveCompileSpec(targetId, extraSpecs)
  return compilePlugin(source, spec, compileOptions)
}
