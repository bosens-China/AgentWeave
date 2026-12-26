import type {
  Candidate,
  ResourceKind,
  ScanIssue,
  Target,
} from '@agentweave/protocol'
import { errorMessage } from '../errors.js'
import { normalizeResource } from '../central/resource.js'
import { validateImport } from '../central/validation.js'
import { resourceDescription } from '../central/resource-description.js'
import type { PluginEntry } from './types.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hasRuntimePluginDriver } from './external/external.js'
import { fingerprint } from './files.js'
import { readInstructions } from './instructions/instructions.js'
import { readMcp } from './mcp/mcp.js'
import { readPlugins } from './plugin/plugins.js'
import { matchBuiltinMcpRule } from './builtin/builtin-rules.js'
import { readSkills } from './skills.js'
import { resolveTargets, targetFor } from './targets.js'
import { mergeScanSections } from './scan-merge.js'

export { applySync, inspectSyncPlan, previewSync } from './sync/sync.js'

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
        {
          pluginRoot: string
          builtin?: boolean
          managedBy?: PluginEntry['managedBy']
        }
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
        const protectedOrigin = Boolean(managedBy)
        const id = fingerprint(
          protectedOrigin
            ? [target.id, path, resource, managedBy]
            : [target.id, path, resource],
        )
        sources.push({
          id,
          targetId: target.id,
          resourcePath: path,
          physicalHash,
          ...(protectedOrigin && { readOnly: true }),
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
            ...(managedBy && { managedBy }),
            resource: {
              ...checked,
              tags: builtin
                ? [target.id, '内置']
                : managedBy === 'account'
                  ? [target.id, '账号同步']
                  : [target.id],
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
            ...(managedBy && { managedBy }),
            editable: !protectedOrigin,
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
              ...(warningSource?.managedBy && {
                managedBy: warningSource.managedBy,
              }),
              editable: !!path && !warningSource?.managedBy,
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
            if (
              effective &&
              (effective.managed || effective.resource.text?.trim())
            )
              add(effective)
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
  return mergeScanSections(selected, sections)
}
