import type {
  PortableHookEvent,
  StandardHookHandler,
  StandardHooksConfig,
} from '@agentweave/protocol'
import { deepMergeRecords } from '../adapter.js'
import { decodeBase64, encodeJson } from '../source/source.js'
import type {
  CoreTree,
  PluginAgentEntry,
  PluginMcpEntry,
  PluginRuleEntry,
  PluginSkillEntry,
  PluginSource,
} from '../types.js'
import {
  applyImportExclude,
  applyImportFilter,
  applyImportInclude,
  isolateUpstreamSource,
} from './isolate.js'

export {
  applyImportExclude,
  applyImportFilter,
  applyImportInclude,
  isolateUpstreamSource,
}

export type PreparedUpstreamSource = {
  originLabel: string
  namespace: string
  source: PluginSource
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function mergePiPackageJsonBase64(prevB64: string, nextB64: string): string {
  const prev = JSON.parse(decodeBase64(prevB64)) as Record<string, unknown>
  const next = JSON.parse(decodeBase64(nextB64)) as Record<string, unknown>
  const merged = deepMergeRecords(prev, next)
  const prevPi = isRecord(prev.pi) ? prev.pi : {}
  const nextPi = isRecord(next.pi) ? next.pi : {}
  const piOut: Record<string, unknown> = {
    ...(isRecord(merged.pi) ? merged.pi : {}),
  }
  for (const field of ['extensions', 'prompts', 'themes', 'skills'] as const) {
    const a = Array.isArray(prevPi[field]) ? (prevPi[field] as unknown[]) : []
    const b = Array.isArray(nextPi[field]) ? (nextPi[field] as unknown[]) : []
    if (a.length || b.length) {
      piOut[field] = [...new Set([...a, ...b])]
    }
  }
  if (Object.keys(piOut).length) merged.pi = piOut
  return encodeJson(merged)
}

export function composePluginSources(options: {
  upstreams: PreparedUpstreamSource[]
  host: PluginSource
}): PluginSource {
  const { upstreams, host } = options
  if (!upstreams.length) return host

  const usedNamespaces = new Map<string, string>()
  const skillMap = new Map<
    string,
    { entry: PluginSkillEntry; origin: string }
  >()
  const mcpMap = new Map<string, { entry: PluginMcpEntry; origin: string }>()
  const ruleMap = new Map<string, { entry: PluginRuleEntry; origin: string }>()
  const agentMap = new Map<
    string,
    { entry: PluginAgentEntry; origin: string }
  >()
  const mergedHooks: StandardHooksConfig['hooks'] = {}
  const hookDescriptions: string[] = []
  const mergedPlatforms: Record<string, CoreTree> = {}
  const platformOrigins: Record<string, Record<string, string>> = {}
  const mergedAssets: CoreTree = { files: {}, modes: {} }
  const mergedRuntime: CoreTree = { files: {}, modes: {} }
  const warnings: string[] = []

  const hostSkillIds = new Set(host.skills.map((s) => s.id))
  const hostMcpIds = new Set(host.mcps.map((m) => m.id))
  const hostRuleIds = new Set(host.rules.map((r) => r.id))
  const hostAgentIds = new Set(host.agents.map((a) => a.id))

  for (const item of upstreams) {
    const prevNsOrigin = usedNamespaces.get(item.namespace)
    if (prevNsOrigin) {
      throw new Error(
        `多个上游源使用了相同的模块命名空间「${item.namespace}」（${prevNsOrigin} 与 ${item.originLabel}），请在 imports 配置中通过 as 指定不同别名`,
      )
    }
    usedNamespaces.set(item.namespace, item.originLabel)

    const isolated = isolateUpstreamSource(item.source, item.namespace)
    for (const w of isolated.warnings ?? []) {
      warnings.push(`[${item.originLabel}] ${w}`)
    }

    for (const skill of isolated.skills) {
      const prev = skillMap.get(skill.id)
      if (prev && !hostSkillIds.has(skill.id)) {
        throw new Error(
          `多个上游源存在同名 Skill「${skill.id}」（来自 ${prev.origin} 与 ${item.originLabel}），请在 imports 中使用 exclude 剔除其一或在顶层覆盖`,
        )
      }
      skillMap.set(skill.id, { entry: skill, origin: item.originLabel })
    }

    for (const mcp of isolated.mcps) {
      const prev = mcpMap.get(mcp.id)
      if (prev && !hostMcpIds.has(mcp.id)) {
        throw new Error(
          `多个上游源存在同名 MCP 服务「${mcp.id}」（来自 ${prev.origin} 与 ${item.originLabel}），请在 imports 中使用 exclude 剔除其一或在顶层覆盖`,
        )
      }
      mcpMap.set(mcp.id, { entry: mcp, origin: item.originLabel })
    }

    for (const rule of isolated.rules) {
      const prev = ruleMap.get(rule.id)
      if (prev && !hostRuleIds.has(rule.id)) {
        throw new Error(
          `多个上游源存在同名规则「${rule.filename}」（来自 ${prev.origin} 与 ${item.originLabel}），请在 imports 中使用 exclude 剔除其一或在顶层覆盖`,
        )
      }
      ruleMap.set(rule.id, { entry: rule, origin: item.originLabel })
    }

    for (const agent of isolated.agents) {
      const prev = agentMap.get(agent.id)
      if (prev && !hostAgentIds.has(agent.id)) {
        throw new Error(
          `多个上游源存在同名子智能体「${agent.filename}」（来自 ${prev.origin} 与 ${item.originLabel}），请在 imports 中使用 exclude 剔除其一或在顶层覆盖`,
        )
      }
      agentMap.set(agent.id, { entry: agent, origin: item.originLabel })
    }

    if (isolated.hooks) {
      if (isolated.hooks.description) {
        hookDescriptions.push(isolated.hooks.description)
      }
      for (const [event, handlers] of Object.entries(
        isolated.hooks.hooks,
      ) as Array<[PortableHookEvent, StandardHookHandler[]]>) {
        if (!handlers?.length) continue
        mergedHooks[event] = [...(mergedHooks[event] ?? []), ...handlers]
      }
    }

    for (const [targetId, tree] of Object.entries(isolated.platforms)) {
      const targetTree = mergedPlatforms[targetId] ?? { files: {}, modes: {} }
      const origins = platformOrigins[targetId] ?? {}
      const hostHasOverlay = (rel: string) =>
        Boolean(
          host.platforms[targetId]?.files &&
          Object.hasOwn(host.platforms[targetId].files, rel),
        )

      for (const [rel, data] of Object.entries(tree.files)) {
        if (
          targetId === 'pi' &&
          rel === 'package.json' &&
          targetTree.files[rel]
        ) {
          targetTree.files[rel] = mergePiPackageJsonBase64(
            targetTree.files[rel],
            data,
          )
          continue
        }
        if (Object.hasOwn(targetTree.files, rel) && !hostHasOverlay(rel)) {
          throw new Error(
            `多个上游源存在同名 .${targetId}/ 平台文件「${rel}」（来自 ${origins[rel]} 与 ${item.originLabel}），请在顶层 .${targetId}/${rel} 显式覆盖`,
          )
        }
        targetTree.files[rel] = data
        origins[rel] = item.originLabel
      }
      for (const [rel, mode] of Object.entries(tree.modes ?? {})) {
        targetTree.modes = targetTree.modes ?? {}
        targetTree.modes[rel] = mode
      }
      mergedPlatforms[targetId] = targetTree
      platformOrigins[targetId] = origins
    }

    if (isolated.assets) {
      Object.assign(mergedAssets.files, isolated.assets.files)
      Object.assign(mergedAssets.modes!, isolated.assets.modes ?? {})
    }
    if (isolated.runtimeFiles) {
      const rtPrefix = `_modules/${item.namespace}/`
      for (const [rel, data] of Object.entries(isolated.runtimeFiles.files)) {
        mergedRuntime.files[`${rtPrefix}${rel}`] = data
      }
      for (const [rel, mode] of Object.entries(
        isolated.runtimeFiles.modes ?? {},
      )) {
        mergedRuntime.modes![`${rtPrefix}${rel}`] = mode
      }
    }
  }

  for (const skill of host.skills)
    skillMap.set(skill.id, { entry: skill, origin: 'host' })
  for (const mcp of host.mcps)
    mcpMap.set(mcp.id, { entry: mcp, origin: 'host' })
  for (const agent of host.agents)
    agentMap.set(agent.id, { entry: agent, origin: 'host' })

  const finalRules: PluginRuleEntry[] = [...host.rules]
  for (const { entry } of ruleMap.values()) {
    if (!hostRuleIds.has(entry.id)) finalRules.push(entry)
  }

  if (host.hooks) {
    for (const [event, handlers] of Object.entries(host.hooks.hooks) as Array<
      [PortableHookEvent, StandardHookHandler[]]
    >) {
      if (!handlers?.length) continue
      mergedHooks[event] = [...(mergedHooks[event] ?? []), ...handlers]
    }
  }
  const finalHooks: StandardHooksConfig | undefined = Object.keys(mergedHooks)
    .length
    ? {
        description:
          host.hooks?.description ??
          (hookDescriptions.length ? hookDescriptions.join('；') : undefined),
        hooks: mergedHooks,
      }
    : undefined

  for (const [targetId, hostTree] of Object.entries(host.platforms)) {
    const targetTree = mergedPlatforms[targetId] ?? { files: {}, modes: {} }
    for (const [rel, data] of Object.entries(hostTree.files)) {
      targetTree.files[rel] =
        targetId === 'pi' && rel === 'package.json' && targetTree.files[rel]
          ? mergePiPackageJsonBase64(targetTree.files[rel], data)
          : data
    }
    for (const [rel, mode] of Object.entries(hostTree.modes ?? {})) {
      targetTree.modes = targetTree.modes ?? {}
      targetTree.modes[rel] = mode
    }
    mergedPlatforms[targetId] = targetTree
  }

  if (host.assets) {
    Object.assign(mergedAssets.files, host.assets.files)
    Object.assign(mergedAssets.modes!, host.assets.modes ?? {})
  }
  if (host.runtimeFiles) {
    Object.assign(mergedRuntime.files, host.runtimeFiles.files)
    Object.assign(mergedRuntime.modes!, host.runtimeFiles.modes ?? {})
  }
  for (const w of host.warnings ?? []) warnings.push(w)

  const cleanModes = (modes?: Record<string, number>) =>
    modes && Object.keys(modes).length ? modes : undefined

  return {
    config: host.config,
    meta: host.meta,
    skills: [...skillMap.values()].map((item) => item.entry),
    mcps: [...mcpMap.values()].map((item) => item.entry),
    agents: [...agentMap.values()].map((item) => item.entry),
    rules: finalRules,
    ...(finalHooks && { hooks: finalHooks }),
    platforms: Object.fromEntries(
      Object.entries(mergedPlatforms).map(([id, tree]) => [
        id,
        {
          files: tree.files,
          ...(cleanModes(tree.modes) && { modes: cleanModes(tree.modes) }),
        },
      ]),
    ),
    ...(Object.keys(mergedAssets.files).length && {
      assets: {
        files: mergedAssets.files,
        ...(cleanModes(mergedAssets.modes) && {
          modes: cleanModes(mergedAssets.modes),
        }),
      },
    }),
    ...(Object.keys(mergedRuntime.files).length && {
      runtimeFiles: {
        files: mergedRuntime.files,
        ...(cleanModes(mergedRuntime.modes) && {
          modes: cleanModes(mergedRuntime.modes),
        }),
      },
    }),
    ...(warnings.length && { warnings }),
  }
}
