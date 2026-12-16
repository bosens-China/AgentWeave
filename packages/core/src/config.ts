import { BUILD_MANIFEST_FILE } from '@agentweave/protocol'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { resolvePluginImports } from './compose/spec.js'
import {
  TARGET_ID_PATTERN,
  isBuildableAdapter,
  isRecord,
  isUnpackableAdapter,
  normalizeRelativePath,
  optionalPath,
  resolveAdapters,
  resolveCopyRules,
  resolveExcludeRules,
  resolveMarketplace,
  resolveRulesConfig,
} from './config-resolve.js'
import { loadTsModule } from './module-loader.js'
import type {
  AgentWeaveConfig,
  ResolvedSourceConfig,
  SourceConfigInput,
} from './types.js'

export { BUILD_MANIFEST_FILE, normalizeRelativePath }

export const AGENTWEAVE_SOURCE_DIR = 'agentweave'

export const AGENTWEAVE_CONFIG_FILES = [
  'agentweave.config.ts',
  'agentweave.config.mts',
  'agentweave.config.mjs',
  'agentweave.config.js',
  'agentweave.config.json',
] as const

export const AGENTWEAVE_LOCAL_CONFIG_FILES = [
  'agentweave.local.ts',
  'agentweave.local.mts',
  'agentweave.local.mjs',
  'agentweave.local.js',
  'agentweave.local.json',
] as const

export const BUILTIN_TARGET_IDS = [
  'codex',
  'claude',
  'cursor',
  'antigravity',
] as const

export type BuiltinTargetId = (typeof BUILTIN_TARGET_IDS)[number]

export const FIXED_SOURCE_PATHS = {
  manifest: 'plugin.json',
  skills: 'skills',
  mcp: 'mcp.json',
  agents: 'agents',
  rules: 'rules',
  hooks: 'hooks.json',
} as const

export const DEFAULT_SOURCE_CONFIG: ResolvedSourceConfig = {
  outDir: '.',
  targets: [...BUILTIN_TARGET_IDS],
  explicitTargets: false,
  marketplace: { enabled: true },
  explicitMarketplace: false,
  rules: { fallbackToInstructions: true },
  copy: [],
  exclude: [],
  imports: [],
  adapters: [],
}

export function defineConfig(config: AgentWeaveConfig): AgentWeaveConfig {
  return config
}

export function resolveSourceConfig(
  raw?: SourceConfigInput,
): ResolvedSourceConfig {
  if (raw === undefined || raw === null) {
    return {
      ...DEFAULT_SOURCE_CONFIG,
      targets: [...DEFAULT_SOURCE_CONFIG.targets],
      marketplace: { ...DEFAULT_SOURCE_CONFIG.marketplace },
      rules: { ...DEFAULT_SOURCE_CONFIG.rules },
      copy: [],
      exclude: [],
      imports: [],
      adapters: [],
    }
  }
  if (!isRecord(raw)) {
    throw new Error('AgentWeave 配置必须是对象')
  }
  const outDir = optionalPath(
    raw.outDir,
    DEFAULT_SOURCE_CONFIG.outDir,
    'outDir',
  )
  const adapters = resolveAdapters(raw.adapters)
  let targets = [
    ...DEFAULT_SOURCE_CONFIG.targets,
    ...adapters
      .filter((adapter) => {
        const record = adapter as unknown as Record<string, unknown>
        return isBuildableAdapter(record) || isUnpackableAdapter(record)
      })
      .map((adapter) => adapter.id)
      .filter((id) => !(BUILTIN_TARGET_IDS as readonly string[]).includes(id)),
  ]
  const priorExplicitTargets =
    typeof (raw as Partial<ResolvedSourceConfig>).explicitTargets === 'boolean'
      ? (raw as Partial<ResolvedSourceConfig>).explicitTargets
      : undefined
  const priorExplicitMarketplace =
    typeof (raw as Partial<ResolvedSourceConfig>).explicitMarketplace ===
    'boolean'
      ? (raw as Partial<ResolvedSourceConfig>).explicitMarketplace
      : undefined
  let explicitTargets = false
  if (raw.targets !== undefined) {
    if (
      !Array.isArray(raw.targets) ||
      !raw.targets.length ||
      raw.targets.some(
        (item) =>
          typeof item !== 'string' || !TARGET_ID_PATTERN.test(item.trim()),
      )
    ) {
      throw new Error('targets 必须是非空平台 ID 列表')
    }
    targets = [...new Set(raw.targets.map((item) => item.trim()))]
    explicitTargets = priorExplicitTargets ?? true
  }
  const { marketplace, explicitMarketplace } =
    priorExplicitMarketplace === false
      ? {
          marketplace: { enabled: outDir === '.' },
          explicitMarketplace: false,
        }
      : resolveMarketplace(raw.marketplace, outDir)
  const rules = resolveRulesConfig(raw.rules)
  const copy = resolveCopyRules(raw.copy)
  const exclude = resolveExcludeRules(raw.exclude)
  const maybeResolvedImports = (raw as unknown as Partial<ResolvedSourceConfig>)
    .imports
  const imports =
    Array.isArray(maybeResolvedImports) &&
    maybeResolvedImports.every(
      (item) =>
        isRecord(item) &&
        typeof (item as Record<string, unknown>).lockKey === 'string',
    )
      ? [...maybeResolvedImports]
      : resolvePluginImports(raw.imports)
  let prepare: string | undefined
  if (raw.prepare !== undefined) {
    if (typeof raw.prepare !== 'string' || !raw.prepare.trim()) {
      throw new Error('prepare 必须是非空命令字符串')
    }
    prepare = raw.prepare.trim()
  }

  let plugin: AgentWeaveConfig['plugin']
  if (raw.plugin !== undefined) {
    if (!isRecord(raw.plugin)) {
      throw new Error('plugin 元信息配置必须是对象')
    }
    plugin = raw.plugin as AgentWeaveConfig['plugin']
  }

  return {
    outDir,
    targets,
    explicitTargets,
    marketplace,
    explicitMarketplace,
    rules,
    copy,
    exclude,
    imports,
    ...(prepare && { prepare }),
    adapters,
    ...(plugin && { plugin }),
  }
}

export async function findConfigFile(
  sourceDir: string,
): Promise<string | undefined> {
  const root = resolve(sourceDir)
  for (const filename of AGENTWEAVE_CONFIG_FILES) {
    const candidate = join(root, filename)
    try {
      const info = await stat(candidate)
      if (info.isFile()) return candidate
    } catch {
      // Try next candidate filename.
    }
  }
  return undefined
}

export async function loadSourceConfig(
  sourceDir: string,
): Promise<{ config: ResolvedSourceConfig; configPath?: string }> {
  const configPath = await findConfigFile(sourceDir)
  if (!configPath) {
    return { config: resolveSourceConfig() }
  }
  const loaded = await loadTsModule<Record<string, unknown>>(configPath)
  const exported = loaded.default ?? loaded.config ?? loaded
  const raw =
    typeof exported === 'function'
      ? await (exported as () => unknown | Promise<unknown>)()
      : exported
  return {
    config: resolveSourceConfig(raw as AgentWeaveConfig),
    configPath,
  }
}

export async function loadLocalOverrides(
  sourceDir: string,
): Promise<Record<string, string>> {
  const root = resolve(sourceDir)
  let localPath: string | undefined
  for (const filename of AGENTWEAVE_LOCAL_CONFIG_FILES) {
    const candidate = join(root, filename)
    try {
      const info = await stat(candidate)
      if (info.isFile()) {
        localPath = candidate
        break
      }
    } catch {
      // Try next candidate.
    }
  }
  if (!localPath) return {}
  const loaded = await loadTsModule<Record<string, unknown>>(localPath)
  const exported = loaded.default ?? loaded.config ?? loaded
  const raw =
    typeof exported === 'function'
      ? await (exported as () => unknown | Promise<unknown>)()
      : exported
  if (!isRecord(raw)) {
    throw new Error(`${localPath} 必须导出配置对象`)
  }
  if (raw.overrides !== undefined && !isRecord(raw.overrides)) {
    throw new Error(`${localPath} 的 overrides 字段必须是对象`)
  }
  const rawMap = isRecord(raw.overrides) ? raw.overrides : raw
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawMap)) {
    if (key === 'overrides') continue
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`本地覆盖配置项「${key}」必须是非空路径字符串`)
    }
    result[key.trim()] = value.trim()
  }
  return result
}

export function platformFolderFor(targetId: string): string {
  return `.${targetId}`
}
