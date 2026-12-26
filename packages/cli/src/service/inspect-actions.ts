import type {
  Api,
  InspectItem,
  InspectResult,
  Resource,
  ResourceKind,
} from '@agentweave/protocol'
import { join } from 'node:path'
import { keyOf } from '../adapters/files.js'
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
  inboundCandidates,
  RequestError,
  stringList,
  type Settings,
} from './helpers.js'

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

      const [scanned, resources, settings] = await Promise.all([
        scanTargets({ home, repositoryRoot, targetIds }),
        listResources(),
        readSettings(),
      ])
      const { candidates, warnings, issues, targets } = scanned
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

      compared.candidates.forEach((candidate, index) => {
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

        if (kindSet && !kindSet.has(raw.kind)) return

        const isBuiltin =
          candidate.builtin === true || candidate.managedBy === 'builtin'
        const isAccount = candidate.managedBy === 'account'
        if (!includeAll) {
          if (isBuiltin) {
            filteredBuiltin += 1
            return
          }
          if (isAccount) {
            filteredAccount += 1
            return
          }
        }

        const meta = resourceMetadata(raw)
        const filePaths = raw.files ? Object.keys(raw.files).sort() : undefined
        const version = candidate.version ?? meta.version
        const description = candidate.description ?? meta.description
        const author = candidate.author ?? meta.author

        items.push({
          id: candidate.id,
          kind: raw.kind,
          resourceId: raw.id,
          name: raw.name,
          targetId: candidate.targetId,
          readers: readerIds,
          physicalPath: candidate.physicalPath ?? '',
          status: candidate.status,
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
      })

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

      const shouldReadInstructions = !kindSet || kindSet.has('instructions')
      const { files: instructions } = shouldReadInstructions
        ? await inspectTargetInstructions({
            home,
            repositoryRoot,
            targetIds: targets.map((t) => t.id),
          })
        : { files: [] }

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
        issues: visibleIssues,
        warnings: visibleWarnings,
        filtered: { builtin: filteredBuiltin, account: filteredAccount },
      }
    },
  } satisfies {
    inspect: (body: Record<string, unknown>) => Promise<Api['inspect']['response']>
  }
}
