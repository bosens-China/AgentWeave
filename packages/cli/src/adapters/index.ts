import type {
  Candidate,
  Resource,
  ResourceKind,
  ScanIssue,
  Target,
} from '@agentweave/protocol'
import { errorMessage } from '../errors.js'
import { normalizeResource, sameContent } from '../central/resource.js'
import { validateImport } from '../central/validation.js'
import { resourceDescription } from '../central/resource-description.js'
import type { PluginEntry } from './types.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hasRuntimePluginDriver } from './external.js'
import { actualPath, fingerprint, keyOf } from './files.js'
import { readInstructions } from './instructions.js'
import { readMcp } from './mcp.js'
import { readPlugins } from './plugins.js'
import { matchBuiltinMcpRule } from './builtin-rules.js'
import { readSkills } from './skills.js'
import { resolveTargets, targetFor } from './targets.js'

export { applySync, inspectSyncPlan, previewSync } from './sync.js'

function issueReason(error: unknown): string {
  while (error instanceof Error && error.cause instanceof Error)
    error = error.cause
  return errorMessage(error)
}

export async function listTargets({
  home = homedir(),
  repositoryRoot,
}: { home?: string; repositoryRoot?: string } = {}): Promise<Target[]> {
  const targets = await resolveTargets({ home, repositoryRoot })
  return targets.map(
    ({
      id,
      name,
      detected,
      builtin,
      pluginSupport,
      usesSharedSkills,
      adapterConfig,
      kinds,
      mcpTransports,
      instructionsPaths,
    }) => ({
      id,
      name,
      detected,
      builtin,
      pluginSupport,
      usesSharedSkills,
      ...(adapterConfig && { adapterConfig }),
      kinds,
      deliveryKinds: [...new Set<ResourceKind>([...kinds, 'plugin'])],
      mcpTransports,
      instructionsPaths,
    }),
  )
}

export type ScanSource = {
  id: string
  targetId: string
  path: string
  resourcePath?: string
  physicalHash?: string
  mcpId?: string
  readOnly?: boolean
  plugin?: { root: string; files?: string[] }
}

export async function scanTargets({
  home = homedir(),
  repositoryRoot,
  targetIds,
}: { home?: string; repositoryRoot?: string; targetIds?: string[] } = {}) {
  const targets = await resolveTargets({ home, repositoryRoot })
  const selected = (
    targetIds
      ? [...new Set(targetIds)].map((id) => targetFor(targets, id))
      : targets
  ).filter((target) => target.detected)
  const sections = await Promise.all(
    selected.map(async (target) => {
      const candidates: Candidate[] = []
      const warnings: string[] = []
      const issues: ScanIssue[] = []
      const sources: ScanSource[] = []
      const warningRoots = new Map<
        string,
        { pluginRoot: string; builtin?: boolean }
      >()
      const builtinPlugins = new Set<string>()
      function add({
        resource,
        path,
        managedBy,
        updatedAt,
        physicalHash,
      }: Pick<
        PluginEntry,
        'resource' | 'path' | 'managedBy' | 'updatedAt' | 'physicalHash'
      >) {
        const builtin = managedBy === 'builtin'
        const id = fingerprint(
          builtin
            ? [target.id, path, resource, 'builtin']
            : [target.id, path, resource],
        )
        sources.push({
          id,
          targetId: target.id,
          resourcePath: path,
          physicalHash,
          ...(builtin && { readOnly: true }),
          path:
            resource.kind === 'skill' && !path.endsWith('.md')
              ? join(path, 'SKILL.md')
              : path,
          ...(resource.kind === 'mcp' && { mcpId: resource.id }),
          ...(resource.kind === 'plugin' && {
            plugin: { root: path, files: Object.keys(resource.files ?? {}) },
          }),
        })
        try {
          const checked = normalizeResource(validateImport(resource))
          candidates.push({
            id,
            targetId: target.id,
            ...(updatedAt && { updatedAt }),
            ...(builtin && { builtin: true }),
            resource: {
              ...checked,
              tags: builtin ? [target.id, '内置'] : [target.id],
            },
          })
        } catch (error) {
          const reason = issueReason(error)
          const warning = `${target.name} 的 ${resource.name}（${path}）：${errorMessage(error)}`
          warnings.push(warning)
          issues.push({
            id,
            targetId: target.id,
            kind: resource.kind,
            name: resource.name,
            description: resourceDescription(resource),
            warning,
            reason,
            ...(builtin && { builtin: true }),
            editable: true,
          })
        }
      }
      async function scan<T>(
        kind: ResourceKind,
        handler: () => Promise<T>,
        consume: (snapshot: T) => void,
        mcpPath?: string,
      ) {
        const before = warnings.length
        try {
          const snapshot = await handler()
          consume(snapshot)
        } catch (error) {
          warnings.push(`${target.name}：${errorMessage(error)}`)
        }
        for (const warning of warnings.slice(before)) {
          if (!issues.some((issue) => issue.warning === warning)) {
            const id = fingerprint([target.id, kind, warning])
            const warningSource = warningRoots.get(warning)
            const pluginRoot = warningSource?.pluginRoot
            const path = pluginRoot ?? mcpPath
            const name =
              kind === 'mcp'
                ? undefined
                : warning.match(
                    /的\s*(?:Skill|插件|本地包)\s+(.+?)(?:（|：)/,
                  )?.[1]
            if (path)
              sources.push({
                id,
                targetId: target.id,
                path,
                ...(pluginRoot && { plugin: { root: pluginRoot } }),
                ...(warningSource?.builtin && { readOnly: true }),
              })
            const detail =
              warning.match(/^.*?）：([\s\S]*)$/)?.[1] ??
              (name ? warning.match(/^.*?：([\s\S]*)$/)?.[1] : undefined) ??
              (warning.startsWith(`${target.name}：`)
                ? warning.slice(target.name.length + 1)
                : warning)
            issues.push({
              id,
              targetId: target.id,
              kind,
              name,
              warning,
              reason: detail.replace(/^(?:[^：\n]+\/)+[^：\n]+：\s*/u, ''),
              ...(warningSource?.builtin && { builtin: true }),
              editable: !!path,
            })
          }
        }
      }
      if (target.plugin || hasRuntimePluginDriver(target.pluginDriver))
        await scan(
          'plugin',
          () => readPlugins(target, { validate: true }),
          ({ entries, warnings: messages, warningSources: sourcePaths }) => {
            entries.forEach(add)
            for (const entry of entries)
              if ('managedBy' in entry && entry.managedBy === 'builtin')
                builtinPlugins.add(entry.resource.id)
            warnings.push(...messages)
            sourcePaths.forEach((source) =>
              warningRoots.set(source.warning, source),
            )
          },
        )
      if (target.instructions)
        await scan(
          'instructions',
          () => readInstructions(target),
          ({ effective }) => {
            if (effective) add(effective)
          },
        )
      if (target.mcp) {
        const location = target.mcp
        await scan(
          'mcp',
          () => readMcp(target, location),
          ({ entries, invalidEntries }) => {
            entries.forEach((entry) =>
              add({
                ...entry,
                ...(matchBuiltinMcpRule(entry.resource, {
                  targetId: target.id,
                  builtinPlugins,
                }) && {
                  managedBy: 'builtin' as const,
                }),
              }),
            )
            for (const { id: mcpId, reason, warning } of invalidEntries) {
              const id = fingerprint([target.id, 'mcp', warning])
              warnings.push(warning)
              issues.push({
                id,
                targetId: target.id,
                kind: 'mcp',
                name: mcpId,
                reason,
                warning,
                editable: true,
              })
              sources.push({
                id,
                targetId: target.id,
                path: location.path,
                mcpId,
              })
            }
          },
          location.path,
        )
      }
      const skillDirectories = [
        ...new Set([
          target.skills,
          ...(target.privateSkills ? [target.privateSkills] : []),
          ...target.sharedSkills,
        ]),
      ]
      for (const directory of skillDirectories) {
        await scan(
          'skill',
          () => readSkills(directory, target),
          ({ entries, warnings: messages }) => {
            entries.forEach(add)
            warnings.push(...messages)
          },
        )
      }
      return { candidates, warnings, issues, sources }
    }),
  )
  const all: Candidate[] = []
  const physical = new Map<string, Candidate>()
  const dedupOrder = (candidate: Candidate) =>
    candidate.resource.kind === 'plugin' &&
    candidate.resource.format === 'portable'
      ? 0
      : 1
  const flatItems = sections
    .flatMap((section) => {
      const sourceMap = new Map(section.sources.map((s) => [s.id, s]))
      return section.candidates.map((candidate) => ({
        candidate,
        source: sourceMap.get(candidate.id)!,
      }))
    })
    .sort((a, b) => dedupOrder(a.candidate) - dedupOrder(b.candidate))

  for (const { candidate, source } of flatItems) {
    const path = await actualPath(source.path)
    const { tags, ...payload } = candidate.resource
    // An MCP configuration can contain several services. Different native
    // interpretations and protected installs retain separate identities.
    const content =
      payload.kind === 'skill'
        ? (source.physicalHash ??
          fingerprint({ files: payload.files, modes: payload.modes ?? {} }))
        : [payload, candidate.builtin ?? false]
    const id = fingerprint([path, content])
    source.id = id
    const previous =
      physical.get(id) ??
      (!candidate.builtin
        ? all.find(
            (existing) =>
              !existing.builtin &&
              !existing.readers?.includes(candidate.targetId) &&
              existing.resource.kind === candidate.resource.kind &&
              existing.resource.id.normalize('NFC').toLowerCase() ===
                candidate.resource.id.normalize('NFC').toLowerCase() &&
              sameContent(existing.resource, candidate.resource),
          )
        : undefined)
    if (previous) {
      source.id = previous.id
      if (!previous.readers!.includes(candidate.targetId)) {
        previous.readers!.push(candidate.targetId)
        previous.resource.tags = [
          ...new Set([...(previous.resource.tags ?? []), ...(tags ?? [])]),
        ]
      }
    } else {
      Object.assign(candidate, {
        id,
        physicalPath: path,
        readers: [candidate.targetId],
      })
      physical.set(id, candidate)
      all.push(candidate)
    }
  }
  const order = { plugin: 0, instructions: 1, mcp: 2, skill: 3 }
  const components = new Map<
    string,
    { plugin: Candidate; resource: Resource }[]
  >()
  const alternatives = new Map<
    string,
    { ids: Set<string>; labels: Set<string> }
  >()
  function conflict(left: Candidate, right: Candidate, component?: Resource) {
    const related = alternatives.get(left.id) ?? {
      ids: new Set<string>(),
      labels: new Set<string>(),
    }
    related.ids.add(right.id)
    const label = component
      ? `${right.resource.name}（${component.kind === 'skill' ? 'Skill' : 'MCP'}「${component.id}」）`
      : right.resource.name
    related.labels.add(label)
    alternatives.set(left.id, related)
  }
  for (const plugin of all) {
    for (const resource of plugin.resource.components ?? []) {
      if (resource.kind !== 'skill' && resource.kind !== 'mcp') continue
      const key = keyOf(resource)
      const owners = components.get(key) ?? []
      for (const other of owners) {
        if (
          other.plugin.id === plugin.id ||
          sameContent(other.resource, resource)
        )
          continue
        conflict(plugin, other.plugin, resource)
        conflict(other.plugin, plugin, resource)
      }
      owners.push({ plugin, resource })
      components.set(key, owners)
    }
  }
  const annotated = all.map((candidate) => {
    const owners = components.get(keyOf(candidate.resource)) ?? []
    const bundledBy: string[] = []
    for (const owner of owners) {
      if (sameContent(owner.resource, candidate.resource))
        bundledBy.push(owner.plugin.id)
      else {
        conflict(candidate, owner.plugin)
        conflict(owner.plugin, candidate)
      }
    }
    return bundledBy.length ? { ...candidate, bundledBy } : candidate
  })
  return {
    candidates: annotated
      .map((item) => {
        const others = alternatives.get(item.id)
        return others
          ? {
              ...item,
              componentConflict: [...others.labels],
              componentAlternatives: [...others.ids],
            }
          : item
      })
      .sort(
        (first, second) =>
          order[first.resource.kind] - order[second.resource.kind],
      ),
    targets: selected,
    warnings: [...new Set(sections.flatMap((section) => section.warnings))],
    issues: sections.flatMap((section) => section.issues),
    sources: sections.flatMap((section) => section.sources),
  }
}
