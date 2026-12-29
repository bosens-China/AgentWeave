import type {
  Api,
  InspectItem,
  InspectResult,
  Resource,
  ResourceKind,
} from '@agentweave/protocol'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { actualPath, keyOf } from '../adapters/files.js'
import { inspectTargetHooks } from '../adapters/hooks-inspect.js'
import { scanTargets } from '../adapters/index.js'
import { inspectTargetInstructions } from '../adapters/instructions/inspect.js'
import { matchesProjectedMcp } from '../adapters/mcp/mcp-project.js'
import {
  compared as compareResources,
  matching,
  sameContent,
} from '../central/resource.js'
import { resourceMetadata } from '../central/resource-description.js'
import {
  EMPTY_SYNC_POLICY,
  isResourceAllowedForTarget,
  readSyncPolicy,
} from '../central/sync-policy.js'
import {
  inboundCandidates,
  RequestError,
  stringList,
  type Settings,
} from './helpers.js'
import { detectPluginCapabilityGaps } from './inspect-capabilities.js'
import { detectGuiPathWarnings } from './inspect-path-diag.js'

const VALID_KINDS = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])

function parseKindList(value: unknown): ResourceKind[] | undefined {
  const list = stringList(value, '资源类型', true)
  if (!list?.length) return undefined
  for (const kind of list) {
    if (!VALID_KINDS.has(kind as ResourceKind)) {
      throw new RequestError(
        `未知的资源类型：${kind}（可选：skill、mcp、instructions、plugin）。`,
      )
    }
  }
  return list as ResourceKind[]
}

export function createInspectActions({
  home,
  repositoryRoot,
  listResources,
  readSettings,
}: {
  home: string
  repositoryRoot: string
  listResources: () => Promise<Resource[]>
  readSettings: () => Promise<Settings>
}) {
  return {
    async inspect(body: Record<string, unknown>): Promise<InspectResult> {
      const targetIds = stringList(body.targetIds, 'Agent', true)
      const kinds = parseKindList(body.kinds)
      const includeAll = body.all === true
      const kindSet = kinds?.length ? new Set(kinds) : null

      const [scanned, resources, settings, syncPolicy] = await Promise.all([
        scanTargets({ home, repositoryRoot, targetIds }),
        listResources(),
        readSettings(),
        repositoryRoot
          ? readSyncPolicy(repositoryRoot)
          : Promise.resolve(EMPTY_SYNC_POLICY),
      ])
      const { candidates, warnings, issues, sources, targets } = scanned
      const sourcePathByTarget = new Map<string, string>()
      const sourcePathById = new Map<string, string>()
      for (const s of sources) {
        if (!s.resourcePath) continue
        const targetKey = `${s.id}\0${s.targetId}`
        if (!sourcePathByTarget.has(targetKey)) {
          sourcePathByTarget.set(targetKey, s.resourcePath)
        }
        if (!sourcePathById.has(s.id)) {
          sourcePathById.set(s.id, s.resourcePath)
        }
      }
      const bindings = settings.bindings ?? []
      const compared = compareResources(
        inboundCandidates(candidates, resources, bindings, targets),
        resources,
      )
      const components = resources.flatMap((plugin) =>
        (plugin.components ?? []).map((resource) => ({ plugin, resource })),
      )
      const targetById = new Map(targets.map((target) => [target.id, target]))

      let filteredBuiltin = 0
      let filteredAccount = 0
      const items: InspectItem[] = []

      for (let index = 0; index < compared.candidates.length; index += 1) {
        const candidate = compared.candidates[index]
        const raw = candidates[index].resource
        const readerIds = candidate.readers?.length
          ? candidate.readers
          : [candidate.targetId]
        if (!matching(resources, raw)) {
          const related = components.filter(
            (item) => keyOf(item.resource) === keyOf(raw),
          )
          if (
            related.some(
              (item) =>
                sameContent(item.resource, raw) ||
                matchesProjectedMcp(item.resource, raw, readerIds, (id) =>
                  targetById.get(id),
                ),
            )
          ) {
            candidate.status = 'same'
          } else if (related.length) {
            candidate.status = 'conflict'
            candidate.componentConflict = [
              ...new Set([
                ...(candidate.componentConflict ?? []),
                ...related.map((item) => item.plugin.name),
              ]),
            ]
          }
        }
        if (candidate.status === 'new' && candidate.componentConflict?.length) {
          candidate.status = 'conflict'
        }

        if (kindSet && !kindSet.has(raw.kind)) continue

        const isBuiltin =
          candidate.builtin === true || candidate.managedBy === 'builtin'
        const isAccount = candidate.managedBy === 'account'
        if (!includeAll) {
          if (isBuiltin) {
            filteredBuiltin += 1
            continue
          }
          if (isAccount) {
            filteredAccount += 1
            continue
          }
        }

        const meta = resourceMetadata(raw)
        const filePaths = raw.files ? Object.keys(raw.files).sort() : undefined
        const version = candidate.version ?? meta.version
        const description = candidate.description ?? meta.description
        const author = candidate.author ?? meta.author
        const logicalPath =
          sourcePathByTarget.get(`${candidate.id}\0${candidate.targetId}`) ??
          sourcePathById.get(candidate.id)
        const linkInfo = logicalPath
          ? await lstat(logicalPath).catch(() => null)
          : null
        const isSymlink = Boolean(linkInfo?.isSymbolicLink())
        const symlinkTarget = isSymlink
          ? ((await realpath(logicalPath!).catch(() => null)) ??
            (await readlink(logicalPath!, 'utf8').catch(() => null)) ??
            undefined)
          : undefined
        const excludedReaders = readerIds.filter(
          (tid) => !isResourceAllowedForTarget(syncPolicy, tid, raw),
        )
        const policyExcluded = excludedReaders.length === readerIds.length

        items.push({
          id: candidate.id,
          kind: raw.kind,
          resourceId: raw.id,
          name: raw.name,
          targetId: candidate.targetId,
          readers: readerIds,
          physicalPath:
            (isSymlink && logicalPath) || candidate.physicalPath || '',
          ...(isSymlink && { isSymlink: true }),
          ...(symlinkTarget && { symlinkTarget }),
          status: candidate.status,
          ...(policyExcluded && { policyExcluded: true }),
          ...(excludedReaders.length > 0 && {
            policyExcludedTargets: excludedReaders,
          }),
          ...(candidate.managedBy && { managedBy: candidate.managedBy }),
          ...(isBuiltin && { builtin: true }),
          ...(version && { version }),
          ...(description && { description }),
          ...(author && { author }),
          ...(raw.format && { format: raw.format }),
          ...(filePaths?.length && {
            fileCount: filePaths.length,
            filePaths,
          }),
          ...(meta.mcpTransport && { mcpTransport: meta.mcpTransport }),
          ...(meta.mcpEndpoint && { mcpEndpoint: meta.mcpEndpoint }),
          ...(candidate.bundledBy?.length && {
            bundledBy: candidate.bundledBy,
          }),
          ...(candidate.conflictWithRepository && {
            conflictWithRepository: true,
          }),
          ...(candidate.repositoryComparison && {
            repositoryComparison: candidate.repositoryComparison,
          }),
          ...(candidate.componentConflict?.length && {
            componentConflict: candidate.componentConflict,
          }),
          ...(candidate.updatedAt && { updatedAt: candidate.updatedAt }),
          contentHash: candidate.contentHash,
        })
      }

      const suppressedWarnings = new Set<string>()
      const visibleIssues = issues.filter((issue) => {
        if (kindSet && !kindSet.has(issue.kind)) {
          suppressedWarnings.add(issue.warning)
          return false
        }
        if (!includeAll) {
          if (issue.builtin === true || issue.managedBy === 'builtin') {
            filteredBuiltin += 1
            suppressedWarnings.add(issue.warning)
            return false
          }
          if (issue.managedBy === 'account') {
            filteredAccount += 1
            suppressedWarnings.add(issue.warning)
            return false
          }
        }
        return true
      })
      const visibleWarnings = warnings.filter(
        (warning) => !suppressedWarnings.has(warning),
      )

      const visibleCandidates = candidates.filter((candidate) => {
        if (kindSet && !kindSet.has(candidate.resource.kind)) return false
        if (!includeAll) {
          if (candidate.builtin === true || candidate.managedBy === 'builtin') {
            return false
          }
          if (candidate.managedBy === 'account') return false
        }
        return true
      })

      const shouldReadInstructions = !kindSet || kindSet.has('instructions')
      const shouldReadHooks = !kindSet
      const shouldCheckCapabilities = !kindSet || kindSet.has('plugin')

      const [instructionsResult, hooksResult] = await Promise.all([
        shouldReadInstructions || shouldCheckCapabilities
          ? inspectTargetInstructions({
              home,
              repositoryRoot,
              targetIds: targets.map((t) => t.id),
            })
          : Promise.resolve({
              files: [],
              extraRuleFiles: [],
              pluginRuleFiles: [],
            }),
        shouldReadHooks || shouldCheckCapabilities
          ? inspectTargetHooks({ targets })
          : Promise.resolve({ hooks: [], warnings: [] }),
      ])
      const instructions = shouldReadInstructions
        ? await Promise.all(
            instructionsResult.files.map(async (file) => ({
              ...file,
              path: await actualPath(file.path).catch(() => file.path),
            })),
          )
        : []

      const { capabilityGaps, warnings: capabilityWarnings } =
        shouldCheckCapabilities
          ? detectPluginCapabilityGaps({
              candidates,
              resources,
              targets,
              syncPolicy,
              includeAll,
              instructions: instructionsResult.files,
              pluginRuleFiles: instructionsResult.pluginRuleFiles,
              hooks: hooksResult.hooks,
            })
          : { capabilityGaps: [], warnings: [] }

      const visibleHooks = shouldReadHooks ? hooksResult.hooks : []
      const visibleHookWarnings = shouldReadHooks ? hooksResult.warnings : []

      const pathWarnings = detectGuiPathWarnings({
        candidates: visibleCandidates,
        hooks: visibleHooks,
      })

      const allWarnings = [
        ...new Set([
          ...visibleWarnings,
          ...visibleHookWarnings,
          ...capabilityWarnings,
          ...pathWarnings,
        ]),
      ]

      return {
        workspacePath: join(repositoryRoot, 'store'),
        targets: targets.map(
          ({ id, name, usesSharedSkills, pluginSupport }) => ({
            id,
            name,
            usesSharedSkills,
            pluginSupport,
          }),
        ),
        items,
        instructions,
        hooks: visibleHooks,
        capabilityGaps,
        issues: visibleIssues,
        warnings: allWarnings,
        filtered: { builtin: filteredBuiltin, account: filteredAccount },
      }
    },
  } satisfies {
    inspect: (
      body: Record<string, unknown>,
    ) => Promise<Api['inspect']['response']>
  }
}
