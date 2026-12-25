import {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
  CODEX_ALLOWED_MANIFEST_FIELDS,
  CURSOR_ALLOWED_MANIFEST_FIELDS,
  antigravityAdapter,
  claudeAdapter,
  codexAdapter,
  cursorAdapter,
} from '@agentweave/adapters'
import type { ExternalPluginSpec } from '@agentweave/protocol'
import type { BuiltinTargetId } from '../config.js'
import type { TargetCompileSpec } from '../types.js'

export {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
  CODEX_ALLOWED_MANIFEST_FIELDS,
  CURSOR_ALLOWED_MANIFEST_FIELDS,
}

export function pluginRuntimeSpec(input: {
  supportsPluginData?: unknown
  dataVariable?: unknown
  agentFormat?: unknown
  hookToolAliases?: unknown
}): Pick<
  ExternalPluginSpec,
  'supportsPluginData' | 'dataVariable' | 'agentFormat' | 'hookToolAliases'
> {
  const { supportsPluginData, dataVariable, agentFormat, hookToolAliases } =
    input
  if (
    supportsPluginData !== undefined &&
    typeof supportsPluginData !== 'boolean'
  ) {
    throw new Error('pluginSpec.supportsPluginData 必须是布尔值')
  }
  if (
    dataVariable !== undefined &&
    (typeof dataVariable !== 'string' || !dataVariable.trim())
  ) {
    throw new Error('pluginSpec.dataVariable 必须是非空字符串')
  }
  if (
    agentFormat !== undefined &&
    agentFormat !== 'markdown' &&
    agentFormat !== 'codex-toml'
  ) {
    throw new Error('pluginSpec.agentFormat 仅支持 markdown 或 codex-toml')
  }
  const spec: Pick<
    ExternalPluginSpec,
    'supportsPluginData' | 'dataVariable' | 'agentFormat' | 'hookToolAliases'
  > = {}
  if (supportsPluginData !== undefined)
    spec.supportsPluginData = supportsPluginData
  if (dataVariable !== undefined) spec.dataVariable = dataVariable.trim()
  if (agentFormat !== undefined) spec.agentFormat = agentFormat
  if (hookToolAliases !== undefined) {
    if (
      !hookToolAliases ||
      typeof hookToolAliases !== 'object' ||
      Array.isArray(hookToolAliases)
    ) {
      throw new Error('pluginSpec.hookToolAliases 必须是工具别名映射对象')
    }
    spec.hookToolAliases = {}
    for (const [name, pattern] of Object.entries(hookToolAliases)) {
      if (
        !/^[a-zA-Z][\w-]*$/.test(name) ||
        typeof pattern !== 'string' ||
        !pattern.trim()
      ) {
        throw new Error(
          'pluginSpec.hookToolAliases 需要不带 @ 的别名和非空工具名正则',
        )
      }
      spec.hookToolAliases[name] = pattern
    }
  }
  return spec
}

export function compileSpecFromExternal(input: {
  id: string
  name: string
  privateDir?: string
  pluginSpec: ExternalPluginSpec
}): TargetCompileSpec {
  const spec = input.pluginSpec
  return {
    id: input.id,
    name: input.name,
    manifestPath: spec.manifestPath ?? 'plugin.json',
    ...(spec.manifestSchema && { manifestSchema: spec.manifestSchema }),
    mcpPath: spec.mcpPath ?? 'mcp.json',
    ...(spec.mcpSchema && { mcpSchema: spec.mcpSchema }),
    mcpVariant: spec.mcpVariant ?? 'standard',
    rootVariable: spec.rootVariable,
    ...pluginRuntimeSpec(spec),
    supportsAgents: spec.supportsAgents ?? true,
    rulesFormat: spec.rulesFormat ?? 'none',
    hooksFormat: spec.hooksFormat ?? 'none',
    ...(spec.hooksPath && { hooksPath: spec.hooksPath }),
    allowedManifestFields: spec.allowedManifestFields,
    ...(spec.portableMcpTypes !== undefined && {
      portableMcpTypes: spec.portableMcpTypes,
    }),
    ...(spec.privateDir || input.privateDir
      ? { privateDir: spec.privateDir ?? input.privateDir }
      : {}),
    ...(spec.mergeManifest !== undefined && {
      mergeManifest: spec.mergeManifest,
    }),
  }
}

export const BUILTIN_COMPILE_SPECS: Record<BuiltinTargetId, TargetCompileSpec> =
  {
    codex: compileSpecFromExternal({
      id: codexAdapter.id,
      name: codexAdapter.name,
      pluginSpec: codexAdapter.build!.pluginSpec!,
    }),
    claude: compileSpecFromExternal({
      id: claudeAdapter.id,
      name: claudeAdapter.name,
      pluginSpec: claudeAdapter.build!.pluginSpec!,
    }),
    cursor: compileSpecFromExternal({
      id: cursorAdapter.id,
      name: cursorAdapter.name,
      pluginSpec: cursorAdapter.build!.pluginSpec!,
    }),
    antigravity: compileSpecFromExternal({
      id: antigravityAdapter.id,
      name: antigravityAdapter.name,
      pluginSpec: antigravityAdapter.build!.pluginSpec!,
    }),
  }

export function resolveCompileSpec(
  targetId: string,
  extraTargets?: Record<string, TargetCompileSpec>,
): TargetCompileSpec {
  if (targetId in BUILTIN_COMPILE_SPECS) {
    return BUILTIN_COMPILE_SPECS[targetId as BuiltinTargetId]
  }
  const extra = extraTargets?.[targetId]
  if (extra) return extra
  throw new Error(`未知的编译目标平台：${targetId}`)
}
