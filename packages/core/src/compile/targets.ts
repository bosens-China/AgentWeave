import {
  ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
  antigravityAdapter,
  claudeAdapter,
  codexAdapter,
  cursorAdapter,
} from '@agentweave/adapters'
import type { ExternalPluginSpec } from '@agentweave/protocol'
import type { BuiltinTargetId } from '../config.js'
import type { TargetCompileSpec } from '../types.js'

export { ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS }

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
    supportsAgents: spec.supportsAgents ?? true,
    rulesFormat: spec.rulesFormat ?? 'none',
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
