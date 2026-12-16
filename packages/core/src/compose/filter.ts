import {
  PORTABLE_HOOK_EVENTS,
  type ImportComponentFilter,
  type ImportExcludeFilter,
  type ImportIncludeFilter,
  type PortableHookEvent,
  type StandardHookHandler,
  type StandardHooksConfig,
} from '@agentweave/protocol'
import type { PluginSource } from '../types.js'

const VALID_HOOK_EVENTS = new Set<PortableHookEvent>(PORTABLE_HOOK_EVENTS)

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stripMdExt(name: string): string {
  return name.endsWith('.md') ? name.slice(0, -3) : name
}

function resolveStringOrBoolFilter(
  raw: unknown,
  field: string,
  allowHookCheck = false,
  preserveFalse = false,
): string[] | boolean | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === 'boolean') {
    return raw ? true : preserveFalse ? false : undefined
  }
  if (
    !Array.isArray(raw) ||
    raw.some((item) => typeof item !== 'string' || !item.trim())
  ) {
    throw new Error(`${field} 必须是布尔值或非空字符串数组`)
  }
  const items = [...new Set(raw.map((item) => item.trim()))]
  if (allowHookCheck) {
    for (const item of items) {
      if (!VALID_HOOK_EVENTS.has(item as PortableHookEvent)) {
        throw new Error(`${field} 包含不支持的 Hook 事件名：${item}`)
      }
    }
  }
  return items.length ? items : undefined
}

export function resolveComponentFilter(
  raw: unknown,
  label: string,
  kind: 'include' | 'exclude',
): ImportComponentFilter | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isRecord(raw)) {
    throw new Error(`${label}.${kind} 必须是对象`)
  }
  const keepFalse = kind === 'include'
  const skills = resolveStringOrBoolFilter(
    raw.skills,
    `${label}.${kind}.skills`,
    false,
    keepFalse,
  )
  const mcps = resolveStringOrBoolFilter(
    raw.mcps,
    `${label}.${kind}.mcps`,
    false,
    keepFalse,
  )
  const rules = resolveStringOrBoolFilter(
    raw.rules,
    `${label}.${kind}.rules`,
    false,
    keepFalse,
  )
  const agents = resolveStringOrBoolFilter(
    raw.agents,
    `${label}.${kind}.agents`,
    false,
    keepFalse,
  )
  const hooks = resolveStringOrBoolFilter(
    raw.hooks,
    `${label}.${kind}.hooks`,
    true,
    keepFalse,
  ) as PortableHookEvent[] | boolean | undefined
  const out: ImportComponentFilter = {
    ...(skills !== undefined && { skills }),
    ...(mcps !== undefined && { mcps }),
    ...(rules !== undefined && { rules }),
    ...(agents !== undefined && { agents }),
    ...(hooks !== undefined && { hooks }),
  }
  return Object.keys(out).length ? out : undefined
}

function assertIncludedIdsExist(
  requested: string[],
  availableIds: string[],
  originLabel: string,
  kindLabel: string,
  normalize = (v: string) => v,
): void {
  const available = new Set(availableIds.map(normalize))
  const missing = requested.filter((id) => !available.has(normalize(id)))
  if (missing.length > 0) {
    const hint = availableIds.length
      ? `（可用：${availableIds.slice(0, 8).join('、')}）`
      : '（上游不包含该类组件）'
    throw new Error(
      `上游源「${originLabel}」中未找到 include 指定的 ${kindLabel}：${missing.join('、')}${hint}`,
    )
  }
}

export function applyImportInclude(
  source: PluginSource,
  include?: ImportIncludeFilter,
  originLabel = source.meta.name,
): PluginSource {
  if (!include) return source

  let skills = source.skills
  if (!include.skills) {
    skills = []
  } else if (Array.isArray(include.skills)) {
    assertIncludedIdsExist(
      include.skills,
      source.skills.map((s) => s.id),
      originLabel,
      'Skill',
    )
    const allowed = new Set(include.skills)
    skills = source.skills.filter((s) => allowed.has(s.id))
  }

  let mcps = source.mcps
  if (!include.mcps) {
    mcps = []
  } else if (Array.isArray(include.mcps)) {
    assertIncludedIdsExist(
      include.mcps,
      source.mcps.map((m) => m.id),
      originLabel,
      'MCP 服务',
    )
    const allowed = new Set(include.mcps)
    mcps = source.mcps.filter((m) => allowed.has(m.id))
  }

  let rules = source.rules
  if (!include.rules) {
    rules = []
  } else if (Array.isArray(include.rules)) {
    assertIncludedIdsExist(
      include.rules,
      source.rules.map((r) => r.id),
      originLabel,
      '规则',
      stripMdExt,
    )
    const allowed = new Set(include.rules.map(stripMdExt))
    rules = source.rules.filter(
      (r) => allowed.has(r.id) || allowed.has(r.filename),
    )
  }

  let agents = source.agents
  if (!include.agents) {
    agents = []
  } else if (Array.isArray(include.agents)) {
    assertIncludedIdsExist(
      include.agents,
      source.agents.map((a) => a.id),
      originLabel,
      '子智能体',
      stripMdExt,
    )
    const allowed = new Set(include.agents.map(stripMdExt))
    agents = source.agents.filter(
      (a) => allowed.has(a.id) || allowed.has(a.filename),
    )
  }

  let hooks = source.hooks
  if (!include.hooks) {
    hooks = undefined
  } else if (hooks && Array.isArray(include.hooks)) {
    const allowed = new Set<PortableHookEvent>(include.hooks)
    const nextHooks: StandardHooksConfig['hooks'] = {}
    for (const [event, handlers] of Object.entries(hooks.hooks) as Array<
      [PortableHookEvent, StandardHookHandler[]]
    >) {
      if (allowed.has(event) && handlers?.length) nextHooks[event] = handlers
    }
    hooks = Object.keys(nextHooks).length
      ? {
          ...(hooks.description && { description: hooks.description }),
          hooks: nextHooks,
        }
      : undefined
  }

  return { ...source, skills, mcps, rules, agents, hooks }
}

export function applyImportExclude(
  source: PluginSource,
  exclude?: ImportExcludeFilter,
): PluginSource {
  if (!exclude) return source

  let skills = source.skills
  if (exclude.skills === true) {
    skills = []
  } else if (Array.isArray(exclude.skills) && exclude.skills.length) {
    const blocked = new Set(exclude.skills)
    skills = skills.filter((item) => !blocked.has(item.id))
  }

  let mcps = source.mcps
  if (exclude.mcps === true) {
    mcps = []
  } else if (Array.isArray(exclude.mcps) && exclude.mcps.length) {
    const blocked = new Set(exclude.mcps)
    mcps = mcps.filter((item) => !blocked.has(item.id))
  }

  let rules = source.rules
  if (exclude.rules === true) {
    rules = []
  } else if (Array.isArray(exclude.rules) && exclude.rules.length) {
    const blocked = new Set(exclude.rules.map(stripMdExt))
    rules = rules.filter(
      (item) => !blocked.has(item.id) && !blocked.has(item.filename),
    )
  }

  let agents = source.agents
  if (exclude.agents === true) {
    agents = []
  } else if (Array.isArray(exclude.agents) && exclude.agents.length) {
    const blocked = new Set(exclude.agents.map(stripMdExt))
    agents = agents.filter(
      (item) => !blocked.has(item.id) && !blocked.has(item.filename),
    )
  }

  let hooks = source.hooks
  if (hooks) {
    if (exclude.hooks === true) {
      hooks = undefined
    } else if (Array.isArray(exclude.hooks) && exclude.hooks.length) {
      const blocked = new Set<PortableHookEvent>(exclude.hooks)
      const nextHooks: StandardHooksConfig['hooks'] = {}
      for (const [event, handlers] of Object.entries(hooks.hooks) as Array<
        [PortableHookEvent, StandardHookHandler[]]
      >) {
        if (!blocked.has(event) && handlers?.length) {
          nextHooks[event] = handlers
        }
      }
      hooks = Object.keys(nextHooks).length
        ? {
            ...(hooks.description && { description: hooks.description }),
            hooks: nextHooks,
          }
        : undefined
    }
  }

  return { ...source, skills, mcps, rules, agents, hooks }
}

export function applyImportFilter(
  source: PluginSource,
  options: {
    include?: ImportIncludeFilter
    exclude?: ImportExcludeFilter
    originLabel?: string
  },
): PluginSource {
  const included = applyImportInclude(
    source,
    options.include,
    options.originLabel,
  )
  return applyImportExclude(included, options.exclude)
}
