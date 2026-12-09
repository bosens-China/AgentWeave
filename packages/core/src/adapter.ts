import type {
  BuildInstallStep,
  BuildTargetInstallPlan,
  ExternalAdapterConfig,
  ExternalPluginSpec,
  PluginSupport,
} from '@agentweave/protocol'
import {
  decodeBase64,
  encodeBase64,
  encodeJson,
  splitFrontmatter,
  subtree,
} from './source.js'
import type {
  CompileResult,
  CoreTree,
  PluginMeta,
  PluginSkillEntry,
  PluginSource,
  TargetCompileSpec,
} from './types.js'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function decodeJson<T = Record<string, unknown>>(base64: string): T {
  return JSON.parse(decodeBase64(base64)) as T
}

export function deepMergeRecords(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (isPlainRecord(value) && isPlainRecord(result[key])) {
      result[key] = deepMergeRecords(
        result[key] as Record<string, unknown>,
        value,
      )
    } else {
      result[key] = value
    }
  }
  return result
}

export function skillNameFromMarkdown(
  markdown: string,
  fallback: string,
): string {
  const { frontmatter } = splitFrontmatter(markdown)
  return frontmatter.name?.trim() || fallback
}

export function extractSkillEntries(
  tree: CoreTree,
  skillsDirs: string[] = ['skills'],
): Array<PluginSkillEntry & { name: string }> {
  const seen = new Map<string, PluginSkillEntry & { name: string }>()
  for (const rawDir of skillsDirs) {
    const dir = rawDir.replace(/^\.\//u, '').replace(/\/+$/u, '')
    const prefix = dir ? `${dir}/` : ''
    const paths = Object.keys(tree.files).sort(
      (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
    )
    const roots: string[] = []
    for (const filePath of paths) {
      if (!filePath.startsWith(prefix) || !filePath.endsWith('/SKILL.md'))
        continue
      const folder = filePath.slice(0, -'/SKILL.md'.length)
      if (roots.some((existing) => folder.startsWith(`${existing}/`))) continue
      const id = folder.split('/').pop()
      if (!id) continue
      roots.push(folder)
      const files = subtree(tree.files, folder)
      const modes = subtree(tree.modes, folder)
      const name = skillNameFromMarkdown(decodeBase64(files['SKILL.md']), id)
      seen.set(id, {
        id,
        name,
        files,
        ...(Object.keys(modes).length && { modes }),
      })
    }
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function buildSkillsTree(
  skills: ReadonlyArray<{
    id: string
    files?: Record<string, string>
    modes?: Record<string, number>
  }>,
  skillsRoot = 'skills',
): CoreTree {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const base = skillsRoot.replace(/^\.\//u, '').replace(/\/+$/u, '')
  for (const skill of skills) {
    if (!skill.files || !Object.hasOwn(skill.files, 'SKILL.md')) continue
    const prefix = base ? `${base}/${skill.id}/` : `${skill.id}/`
    for (const [rel, data] of Object.entries(skill.files)) {
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      modes[`${prefix}${rel}`] = mode
    }
  }
  return Object.keys(modes).length ? { files, modes } : { files }
}

export function createPortablePluginManifest(
  meta: Pick<PluginMeta, 'name' | 'version' | 'description'>,
): Record<string, unknown> {
  return {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: meta.name,
    version: meta.version ?? '1.0.0',
    description: meta.description ?? meta.name,
  }
}

export type AdapterCoreHelpers = {
  encodeBase64: typeof encodeBase64
  decodeBase64: typeof decodeBase64
  encodeJson: typeof encodeJson
  decodeJson: typeof decodeJson
  subtree: typeof subtree
  deepMergeRecords: typeof deepMergeRecords
  extractSkillEntries: typeof extractSkillEntries
  buildSkillsTree: typeof buildSkillsTree
  createPortablePluginManifest: typeof createPortablePluginManifest
}

export const ADAPTER_CORE_HELPERS: AdapterCoreHelpers = {
  encodeBase64,
  decodeBase64,
  encodeJson,
  decodeJson,
  subtree,
  deepMergeRecords,
  extractSkillEntries,
  buildSkillsTree,
  createPortablePluginManifest,
}

export type AdapterBuildContext = {
  spec?: TargetCompileSpec
  compileDefault: (spec?: TargetCompileSpec) => CompileResult
  helpers: AdapterCoreHelpers
}

export type MarketplaceBuildContext = {
  marketName: string
  displayName: string
  description: string
  owner: { name: string; email?: string; url?: string }
  category?: string
  sources: PluginSource[]
  outDir: string
}

export type InstallPlanBuildContext = {
  source: PluginSource
  pluginName: string
  warnings: string[]
  /** Build an encoded `merge-json` install step from this adapter's `mcp` config. */
  buildMcpStep: () => BuildInstallStep | null
}

export type UnifiedAdapter = {
  id: string
  name: string
  root?: string
  skills?: string
  usesSharedSkills?: boolean
  flatSkills?: boolean
  instructions?: string | string[]
  instructionsLimit?: number
  instructionsBlockId?: string
  privateDir?: string
  pluginSupport?: PluginSupport
  pluginSpec?: ExternalPluginSpec
  mcp?: ExternalAdapterConfig['mcp']
  detectCommands?: string[]
  detectPaths?: string[]
  compile?: (
    source: PluginSource,
    ctx: AdapterBuildContext,
  ) => CompileResult | Promise<CompileResult>
  transformOverlay?: (
    overlay: CoreTree,
    source: PluginSource,
    target: TargetCompileSpec,
  ) => CoreTree | Promise<CoreTree>
  buildMarketplace?: (
    ctx: MarketplaceBuildContext,
  ) => Record<string, string> | Promise<Record<string, string>>
  /**
   * Emit declarative install metadata into `agentweave-build.json` so the
   * standalone `@agentweave/install` CLI can install built packages without
   * requiring this adapter plugin to be installed on the user's machine.
   */
  buildInstallPlan?: (
    ctx: InstallPlanBuildContext,
  ) =>
    | Omit<BuildTargetInstallPlan, 'targetName'>
    | Promise<Omit<BuildTargetInstallPlan, 'targetName'>>
  discoverPlugin?: (ctx: {
    files: Record<string, string>
    modes: Record<string, number>
    helpers: {
      toText: (base64: string) => string
      subtree: typeof subtree
      encodeJson: typeof encodeJson
      extractSkills: typeof extractSkillEntries
      createPortableManifest: typeof createPortablePluginManifest
    }
  }) => unknown
  readPlugins?: (...args: never[]) => Promise<unknown>
  planPlugins?: (...args: never[]) => Promise<unknown>
}

export function defineAdapter<T extends UnifiedAdapter>(adapter: T): T {
  return adapter
}

export function extractAdapterConfig(
  adapter: UnifiedAdapter,
): ExternalAdapterConfig | null {
  if (!adapter.root) return null
  return {
    id: adapter.id,
    name: adapter.name,
    root: adapter.root,
    ...(adapter.skills && { skills: adapter.skills }),
    ...(adapter.usesSharedSkills !== undefined && {
      usesSharedSkills: adapter.usesSharedSkills,
    }),
    ...(adapter.flatSkills !== undefined && { flatSkills: adapter.flatSkills }),
    ...(adapter.instructions && { instructions: adapter.instructions }),
    ...(adapter.instructionsLimit !== undefined && {
      instructionsLimit: adapter.instructionsLimit,
    }),
    ...(adapter.instructionsBlockId && {
      instructionsBlockId: adapter.instructionsBlockId,
    }),
    ...(adapter.privateDir && { privateDir: adapter.privateDir }),
    ...(adapter.pluginSupport && { pluginSupport: adapter.pluginSupport }),
    ...(adapter.pluginSpec && { pluginSpec: adapter.pluginSpec }),
    ...(adapter.mcp && { mcp: adapter.mcp }),
    ...(adapter.detectCommands && { detectCommands: adapter.detectCommands }),
    ...(adapter.detectPaths && { detectPaths: adapter.detectPaths }),
  }
}
