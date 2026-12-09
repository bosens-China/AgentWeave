import type { ExternalPluginSpec } from '@agentweave/protocol'
import type { BuiltinTargetId } from '../config.js'
import type { TargetCompileSpec } from '../types.js'

export const ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS = [
  '$schema',
  'name',
  'description',
  'logo',
  'suggestedPrompts',
  'displayName',
  'version',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'skills',
  'extensions',
  'disabled',
]

export const BUILTIN_COMPILE_SPECS: Record<BuiltinTargetId, TargetCompileSpec> =
  {
    codex: {
      id: 'codex',
      name: 'Codex',
      manifestPath: 'plugin.json',
      manifestSchema:
        'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      mcpPath: 'mcp.json',
      mcpSchema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpVariant: 'codex',
      rootVariable: '${PLUGIN_ROOT}',
      supportsAgents: true,
      rulesFormat: 'none',
      portableMcpTypes: true,
    },
    claude: {
      id: 'claude',
      name: 'Claude Code',
      manifestPath: '.claude-plugin/plugin.json',
      mcpPath: '.mcp.json',
      mcpVariant: 'claude',
      rootVariable: '${CLAUDE_PLUGIN_ROOT}',
      supportsAgents: true,
      rulesFormat: 'none',
    },
    cursor: {
      id: 'cursor',
      name: 'Cursor',
      manifestPath: '.cursor-plugin/plugin.json',
      mcpPath: '.mcp.json',
      mcpVariant: 'cursor',
      supportsAgents: true,
      rulesFormat: 'cursor-mdc',
    },
    antigravity: {
      id: 'antigravity',
      name: 'Antigravity',
      manifestPath: 'plugin.json',
      mcpPath: 'mcp_config.json',
      mcpVariant: 'antigravity',
      supportsAgents: true,
      rulesFormat: 'antigravity',
      allowedManifestFields: ANTIGRAVITY_ALLOWED_MANIFEST_FIELDS,
    },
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
    mcpPath: spec.mcpPath ?? 'mcp.json',
    mcpVariant: spec.mcpVariant ?? 'standard',
    rootVariable: spec.rootVariable,
    supportsAgents: spec.supportsAgents ?? true,
    rulesFormat: spec.rulesFormat ?? 'none',
    allowedManifestFields: spec.allowedManifestFields,
    ...(spec.privateDir || input.privateDir
      ? { privateDir: spec.privateDir ?? input.privateDir }
      : {}),
    ...(spec.mergeManifest !== undefined && {
      mergeManifest: spec.mergeManifest,
    }),
  }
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
