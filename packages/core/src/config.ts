import { BUILD_MANIFEST_FILE } from '@agentweave/protocol'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadTsModule } from './module-loader.js'
import type {
  AgentWeaveConfig,
  BuildTargetPlugin,
  ResolvedCopyRule,
  ResolvedExcludeRule,
  ResolvedMarketplaceConfig,
  ResolvedSourceConfig,
  SourceConfigInput,
} from './types.js'

export { BUILD_MANIFEST_FILE }

export const AGENTWEAVE_SOURCE_DIR = 'agentweave'

export const AGENTWEAVE_CONFIG_FILES = [
  'agentweave.config.ts',
  'agentweave.config.mts',
  'agentweave.config.mjs',
  'agentweave.config.js',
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
} as const

export const DEFAULT_SOURCE_CONFIG: ResolvedSourceConfig = {
  outDir: '.',
  targets: [...BUILTIN_TARGET_IDS],
  explicitTargets: false,
  marketplace: { enabled: true },
  explicitMarketplace: false,
  copy: [],
  exclude: [],
  adapters: [],
}

const TARGET_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function defineConfig(config: AgentWeaveConfig): AgentWeaveConfig {
  return config
}

export function normalizeRelativePath(value: string, label: string): string {
  if (/[\0\r\n]/u.test(value)) {
    throw new Error(`${label} 不能包含控制字符：${value}`)
  }
  const trimmed = value.trim().replace(/\\/g, '/')
  if (label === 'outDir' && (trimmed === '.' || trimmed === './')) {
    return '.'
  }
  const cleaned = trimmed.replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (!cleaned || cleaned === '.') {
    throw new Error(`${label} 不能为空或指向当前目录`)
  }
  if (cleaned.startsWith('/'))
    throw new Error(`${label} 必须是相对路径：${value}`)
  const parts = cleaned.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..'))
    throw new Error(`${label} 不能包含 .. 或非法路径段：${value}`)
  return cleaned
}

function optionalPath(value: unknown, fallback: string, label: string): string {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') throw new Error(`${label} 必须是字符串`)
  return normalizeRelativePath(value, label)
}

function resolveMarketplace(
  raw: unknown,
  outDir: string,
): { marketplace: ResolvedMarketplaceConfig; explicitMarketplace: boolean } {
  if (raw === undefined || raw === null) {
    return {
      marketplace: { enabled: outDir === '.' },
      explicitMarketplace: false,
    }
  }
  if (raw === false) {
    return { marketplace: { enabled: false }, explicitMarketplace: true }
  }
  if (raw === true) {
    return { marketplace: { enabled: true }, explicitMarketplace: true }
  }
  if (!isRecord(raw)) {
    throw new Error('marketplace 必须是布尔值或配置对象')
  }
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled)
  const owner =
    isRecord(raw.owner) && typeof raw.owner.name === 'string'
      ? {
          name: raw.owner.name.trim(),
          ...(typeof raw.owner.email === 'string' &&
            raw.owner.email.trim() && { email: raw.owner.email.trim() }),
          ...(typeof raw.owner.url === 'string' &&
            raw.owner.url.trim() && { url: raw.owner.url.trim() }),
        }
      : undefined
  let location: 'outDir' | 'root' | undefined
  if (raw.location !== undefined) {
    if (raw.location !== 'outDir' && raw.location !== 'root') {
      throw new Error('marketplace.location 仅支持 outDir 或 root')
    }
    location = raw.location
  }
  return {
    marketplace: {
      enabled,
      ...(typeof raw.name === 'string' &&
        raw.name.trim() && { name: raw.name.trim() }),
      ...(typeof raw.displayName === 'string' &&
        raw.displayName.trim() && { displayName: raw.displayName.trim() }),
      ...(typeof raw.description === 'string' &&
        raw.description.trim() && { description: raw.description.trim() }),
      ...(owner && { owner }),
      ...(typeof raw.category === 'string' &&
        raw.category.trim() && { category: raw.category.trim() }),
      ...(location && { location }),
    },
    explicitMarketplace: true,
  }
}

function resolveExcludeRules(raw: unknown): ResolvedExcludeRule[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new Error('exclude 必须是规则数组')
  }
  return raw.map((item, index) => {
    if (typeof item === 'string') {
      const pattern = item.trim().replace(/\\/g, '/')
      if (!pattern) throw new Error(`exclude[${index}] 不能为空`)
      return { pattern }
    }
    if (!isRecord(item) || typeof item.pattern !== 'string') {
      throw new Error(`exclude[${index}] 必须是字符串或包含 pattern 的对象`)
    }
    const pattern = item.pattern.trim().replace(/\\/g, '/')
    if (!pattern) throw new Error(`exclude[${index}].pattern 不能为空`)
    let targets: string[] | undefined
    if (item.targets !== undefined) {
      if (
        !Array.isArray(item.targets) ||
        !item.targets.length ||
        item.targets.some(
          (id) => typeof id !== 'string' || !TARGET_ID_PATTERN.test(id.trim()),
        )
      ) {
        throw new Error(`exclude[${index}].targets 必须是非空平台 ID 列表`)
      }
      targets = [...new Set(item.targets.map((id) => id.trim()))]
    }
    return {
      pattern,
      ...(targets && { targets }),
    }
  })
}

function resolveCopyRules(raw: unknown): ResolvedCopyRule[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new Error('copy 必须是规则数组')
  }
  return raw.map((item, index) => {
    if (typeof item === 'string') {
      const normalized = normalizeRelativePath(item, `copy[${index}]`)
      return { from: normalized, to: normalized }
    }
    if (!isRecord(item) || typeof item.from !== 'string') {
      throw new Error(`copy[${index}] 必须是路径字符串或包含 from 的对象`)
    }
    const from = normalizeRelativePath(item.from, `copy[${index}].from`)
    const to =
      item.to !== undefined && item.to !== null && item.to !== ''
        ? typeof item.to === 'string'
          ? normalizeRelativePath(item.to, `copy[${index}].to`)
          : (() => {
              throw new Error(`copy[${index}].to 必须是字符串`)
            })()
        : from
    let targets: string[] | undefined
    if (item.targets !== undefined) {
      if (
        !Array.isArray(item.targets) ||
        !item.targets.length ||
        item.targets.some(
          (id) => typeof id !== 'string' || !TARGET_ID_PATTERN.test(id.trim()),
        )
      ) {
        throw new Error(`copy[${index}].targets 必须是非空平台 ID 列表`)
      }
      targets = [...new Set(item.targets.map((id) => id.trim()))]
    }
    return {
      from,
      to,
      ...(targets && { targets }),
    }
  })
}

function isBuildableAdapter(item: Record<string, unknown>): boolean {
  return (
    typeof item.compile === 'function' ||
    isRecord(item.pluginSpec) ||
    (typeof item.manifestPath === 'string' && typeof item.mcpPath === 'string')
  )
}

function isUnpackableAdapter(item: Record<string, unknown>): boolean {
  return (
    typeof item.root === 'string' ||
    typeof item.skills === 'string' ||
    item.usesSharedSkills === true ||
    isRecord(item.mcp) ||
    typeof item.buildInstallPlan === 'function'
  )
}

function resolveAdapters(raw: unknown): BuildTargetPlugin[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new Error('adapters 必须是适配器数组')
  }
  return raw.map((item, index) => {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !TARGET_ID_PATTERN.test(item.id.trim()) ||
      typeof item.name !== 'string' ||
      !item.name.trim()
    ) {
      throw new Error(`adapters[${index}] 必须包含有效的 id 和 name`)
    }
    if (!isBuildableAdapter(item) && !isUnpackableAdapter(item)) {
      throw new Error(
        `adapters[${index}]（${item.id}）必须提供 compile 方法、pluginSpec、目标规格或拆包/安装配置`,
      )
    }
    return item as unknown as BuildTargetPlugin
  })
}

export function resolveSourceConfig(
  raw?: SourceConfigInput,
): ResolvedSourceConfig {
  if (raw === undefined || raw === null) {
    return {
      ...DEFAULT_SOURCE_CONFIG,
      targets: [...DEFAULT_SOURCE_CONFIG.targets],
      marketplace: { ...DEFAULT_SOURCE_CONFIG.marketplace },
      copy: [],
      exclude: [],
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
  const copy = resolveCopyRules(raw.copy)
  const exclude = resolveExcludeRules(raw.exclude)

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
    copy,
    exclude,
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

export function platformFolderFor(targetId: string): string {
  return `.${targetId}`
}
