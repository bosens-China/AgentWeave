import type {
  BuildTargetPlugin,
  ResolvedCopyRule,
  ResolvedExcludeRule,
  ResolvedMarketplaceConfig,
  ResolvedRulesConfig,
} from './types.js'

export const TARGET_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

export function optionalPath(
  value: unknown,
  fallback: string,
  label: string,
): string {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') throw new Error(`${label} 必须是字符串`)
  return normalizeRelativePath(value, label)
}

export function resolveMarketplace(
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

export function resolveRulesConfig(raw: unknown): ResolvedRulesConfig {
  if (raw === undefined || raw === null) {
    return { fallbackToInstructions: true }
  }
  if (typeof raw === 'boolean') {
    return { fallbackToInstructions: raw }
  }
  if (!isRecord(raw)) {
    throw new Error('rules 必须是布尔值或配置对象')
  }
  if (
    raw.fallbackToInstructions !== undefined &&
    typeof raw.fallbackToInstructions !== 'boolean'
  ) {
    throw new Error('rules.fallbackToInstructions 必须是布尔值')
  }
  return {
    fallbackToInstructions: raw.fallbackToInstructions ?? true,
  }
}

export function resolveExcludeRules(raw: unknown): ResolvedExcludeRule[] {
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

export function resolveCopyRules(raw: unknown): ResolvedCopyRule[] {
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

export function isBuildableAdapter(item: Record<string, unknown>): boolean {
  return (
    typeof item.compile === 'function' ||
    isRecord(item.pluginSpec) ||
    (typeof item.manifestPath === 'string' && typeof item.mcpPath === 'string')
  )
}

export function isUnpackableAdapter(item: Record<string, unknown>): boolean {
  return (
    typeof item.root === 'string' ||
    typeof item.skills === 'string' ||
    item.usesSharedSkills === true ||
    isRecord(item.mcp) ||
    typeof item.buildInstallPlan === 'function'
  )
}

export function resolveAdapters(raw: unknown): BuildTargetPlugin[] {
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
