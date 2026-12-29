import type {
  Candidate,
  GlobalHookCommand,
  GlobalHookSnapshot,
  PluginCapability,
  PluginCapabilityGap,
  PluginTargetCapabilities,
  Resource,
  SyncPolicy,
  TargetInstructionFileSnapshot,
  TargetPluginRuleFileSnapshot,
} from '@agentweave/protocol'
import type { NativeTarget } from '../adapters/types.js'
import { isResourceAllowedForTarget } from '../central/sync-policy.js'
import {
  extractPluginCapabilities,
  projectCentralPluginForTarget,
  sortCapabilities,
} from './plugin-capabilities.js'

export { extractPluginCapabilities }

const GLOBAL_HOOK_MATCH_TARGETS = new Set(['cursor', 'antigravity'])
const GENERIC_PARENT_DIRS = new Set([
  'hooks',
  'scripts',
  'bin',
  'local',
  'store',
  'plugins',
  'cache',
  'config',
  'agentweave',
  '.agentweave',
  '.cursor',
  '.gemini',
  '.codex',
  '.claude',
  '.pi',
])

function normalizeKey(value: string): string {
  return value.normalize('NFC').trim().toLowerCase()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function matchesPluginToken(text: string, token: string): boolean {
  const normalized = normalizeKey(token)
  if (normalized.length < 2) return false
  return new RegExp(
    `(?:^|[^a-z0-9])${escapeRegExp(normalized)}(?:$|[^a-z0-9])`,
    'iu',
  ).test(text)
}

function extractCommandMatchTargets(commandLine: string): string[] {
  const targets: string[] = []
  const rawTokens = commandLine.match(/"[^"]*"|'[^']*'|\S+/gu) ?? []
  for (const raw of rawTokens) {
    const token = raw.replace(/^['"]|['"]$/gu, '').trim()
    if (!token) continue
    if (!token.includes('/') && !token.includes('\\')) {
      targets.push(token)
      continue
    }
    const segments = token.replace(/\\/gu, '/').split('/').filter(Boolean)
    if (!segments.length) continue
    const base = segments[segments.length - 1]
    targets.push(base)
    const parent = segments[segments.length - 2]
    if (parent && !GENERIC_PARENT_DIRS.has(parent.toLowerCase())) {
      targets.push(parent)
    }
    for (let i = 0; i < segments.length; i += 1) {
      if (segments[i].toLowerCase() !== 'plugins') continue
      const next = segments[i + 1]
      if (!next) continue
      const nextLower = next.toLowerCase()
      if (nextLower === 'local' && segments[i + 2]) {
        targets.push(segments[i + 2])
      } else if (nextLower === 'cache' && segments[i + 3]) {
        targets.push(segments[i + 3])
      } else if (nextLower !== 'local' && nextLower !== 'cache') {
        targets.push(next)
      }
    }
  }
  return targets
}

function hasMatchingGlobalHook(
  commands: readonly GlobalHookCommand[] | undefined,
  pluginId: string,
  pluginName: string,
): boolean {
  if (!commands?.length) return false
  const tokens = [...new Set([pluginId, pluginName].map(normalizeKey))]
  return commands.some((cmd) => {
    if (cmd.disabled) return false
    const line = [cmd.command, ...(cmd.args ?? [])].join(' ')
    const targets = extractCommandMatchTargets(line)
    return tokens.some(
      (token) =>
        (cmd.group ? matchesPluginToken(cmd.group, token) : false) ||
        targets.some((target) => matchesPluginToken(target, token)),
    )
  })
}

function formatGapSummary(
  pluginName: string,
  entries: PluginTargetCapabilities[],
): string {
  const parts = entries.map((e) => {
    const capText = e.capabilities.length ? e.capabilities.join('/') : '无能力'
    const hooks = e.hookPaths?.length ? `（${e.hookPaths.join('、')}）` : ''
    const missing = e.missingCapabilities.length
      ? `，缺少 ${e.missingCapabilities.join('/')}`
      : ''
    const state = e.installed ? '' : '（未安装/预计）'
    return `${e.targetName}${state}：${capText}${hooks}${missing}`
  })
  return `插件 ${pluginName} 存在跨平台能力差异：${parts.join('；')}`
}

export function detectPluginCapabilityGaps({
  candidates,
  resources,
  targets,
  syncPolicy,
  includeAll,
  instructions = [],
  pluginRuleFiles = [],
  hooks = [],
}: {
  candidates: Candidate[]
  resources: Resource[]
  targets: NativeTarget[]
  syncPolicy: SyncPolicy
  includeAll: boolean
  instructions?: TargetInstructionFileSnapshot[]
  pluginRuleFiles?: TargetPluginRuleFileSnapshot[]
  hooks?: GlobalHookSnapshot[]
}): { capabilityGaps: PluginCapabilityGap[]; warnings: string[] } {
  const targetById = new Map(targets.map((t) => [t.id, t]))

  const activeRulePluginsByTarget = new Map<string, Set<string>>()
  const markActiveRule = (targetId: string, pluginName: string) => {
    const set = activeRulePluginsByTarget.get(targetId) ?? new Set<string>()
    set.add(normalizeKey(pluginName))
    activeRulePluginsByTarget.set(targetId, set)
  }
  for (const file of instructions) {
    for (const block of file.pluginBlocks) {
      if (block.status === 'installed') {
        markActiveRule(file.targetId, block.pluginName)
      }
    }
  }
  for (const ruleFile of pluginRuleFiles) {
    if (ruleFile.status === 'installed') {
      markActiveRule(ruleFile.targetId, ruleFile.pluginName)
    }
  }

  const activeGlobalHooksByTarget = new Map<string, GlobalHookCommand[]>()
  for (const snapshot of hooks) {
    if (
      !GLOBAL_HOOK_MATCH_TARGETS.has(snapshot.targetId) ||
      !snapshot.exists ||
      snapshot.error
    ) {
      continue
    }
    const list = activeGlobalHooksByTarget.get(snapshot.targetId) ?? []
    for (const cmd of snapshot.commands) {
      if (!cmd.disabled) list.push(cmd)
    }
    activeGlobalHooksByTarget.set(snapshot.targetId, list)
  }

  const installedByPlugin = new Map<
    string,
    {
      pluginId: string
      pluginName: string
      perTarget: Map<
        string,
        { capabilities: PluginCapability[]; hookPaths: string[] }
      >
    }
  >()

  for (const candidate of candidates) {
    if (candidate.resource.kind !== 'plugin') continue
    if (
      !includeAll &&
      (candidate.builtin === true ||
        candidate.managedBy === 'builtin' ||
        candidate.managedBy === 'account')
    ) {
      continue
    }
    const key = normalizeKey(candidate.resource.id)
    const nameKey = normalizeKey(candidate.resource.name)
    const record = installedByPlugin.get(key) ?? {
      pluginId: candidate.resource.id,
      pluginName: candidate.resource.name,
      perTarget: new Map(),
    }
    const readers = candidate.readers?.length
      ? candidate.readers
      : [candidate.targetId]
    for (const tid of readers) {
      const extracted = extractPluginCapabilities(candidate.resource, tid)
      const caps = new Set<PluginCapability>(extracted.capabilities)
      const activeRules = activeRulePluginsByTarget.get(tid)
      if (activeRules && (activeRules.has(key) || activeRules.has(nameKey))) {
        caps.add('rules')
      }
      if (
        !caps.has('hooks') &&
        hasMatchingGlobalHook(
          activeGlobalHooksByTarget.get(tid),
          candidate.resource.id,
          candidate.resource.name,
        )
      ) {
        caps.add('hooks')
      }
      const prev = record.perTarget.get(tid)
      record.perTarget.set(tid, {
        capabilities: sortCapabilities([
          ...(prev?.capabilities ?? []),
          ...caps,
        ]),
        hookPaths: [
          ...new Set([...(prev?.hookPaths ?? []), ...extracted.hookPaths]),
        ].sort(),
      })
    }
    installedByPlugin.set(key, record)
  }

  const centralPlugins = new Map(
    resources
      .filter((r) => r.kind === 'plugin')
      .map((r) => [r.id.normalize('NFC').toLowerCase(), r] as const),
  )

  const capabilityGaps: PluginCapabilityGap[] = []
  const warnings: string[] = []
  const allKeys = [
    ...new Set([...installedByPlugin.keys(), ...centralPlugins.keys()]),
  ].sort()

  for (const key of allKeys) {
    const installed = installedByPlugin.get(key)
    const central = centralPlugins.get(key)
    const pluginId = installed?.pluginId ?? central!.id
    const pluginName = installed?.pluginName ?? central!.name

    const rawEntries: Array<{
      targetId: string
      targetName: string
      installed: boolean
      capabilities: PluginCapability[]
      hookPaths: string[]
    }> = []
    const covered = new Set<string>()

    if (installed) {
      for (const [tid, info] of installed.perTarget.entries()) {
        covered.add(tid)
        rawEntries.push({
          targetId: tid,
          targetName: targetById.get(tid)?.name ?? tid,
          installed: true,
          capabilities: info.capabilities,
          hookPaths: info.hookPaths,
        })
      }
    }
    if (central) {
      for (const target of targets) {
        if (
          covered.has(target.id) ||
          !isResourceAllowedForTarget(syncPolicy, target.id, central)
        ) {
          continue
        }
        const projected = projectCentralPluginForTarget(central, target.id)
        rawEntries.push({
          targetId: target.id,
          targetName: target.name,
          installed: false,
          capabilities: projected.capabilities,
          hookPaths: projected.hookPaths,
        })
      }
    }
    if (rawEntries.length < 2) continue

    const allCapabilities = sortCapabilities(
      rawEntries.flatMap((e) => e.capabilities),
    )
    const targetEntries: PluginTargetCapabilities[] = rawEntries.map((e) => {
      const capSet = new Set(e.capabilities)
      return {
        targetId: e.targetId,
        targetName: e.targetName,
        installed: e.installed,
        capabilities: e.capabilities,
        missingCapabilities: allCapabilities.filter((cap) => !capSet.has(cap)),
        ...(e.hookPaths.length > 0 && { hookPaths: e.hookPaths }),
      }
    })
    if (!targetEntries.some((e) => e.missingCapabilities.length > 0)) continue

    const summary = formatGapSummary(pluginName, targetEntries)
    capabilityGaps.push({
      pluginId,
      pluginName,
      allCapabilities,
      targets: targetEntries,
      summary,
    })
    warnings.push(summary)
  }

  return { capabilityGaps, warnings }
}
