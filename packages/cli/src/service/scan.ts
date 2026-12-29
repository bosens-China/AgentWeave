import type { Resource } from '@agentweave/protocol'
import { keyOf } from '../adapters/files.js'
import { scanTargets } from '../adapters/index.js'
import { matchesProjectedMcp } from '../adapters/mcp/mcp-project.js'
import {
  EMPTY_SYNC_POLICY,
  isResourceAllowedForTarget,
  readSyncPolicy,
} from '../central/sync-policy.js'
import {
  compared as compareResources,
  matching,
  sameContent,
} from '../central/resource.js'
import { compareLocalSnapshot } from '../local-snapshot.js'
import { inboundCandidates, stringList, type Settings } from './helpers.js'
import { slimCandidateResource } from './payload-slim.js'

export function createScanHelpers({
  home,
  repositoryRoot,
  listResources,
  readSettings,
  saveSettings,
}: {
  home: string
  repositoryRoot: string
  listResources: () => Promise<Resource[]>
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
}) {
  async function scan(body: Record<string, unknown>) {
    const targetIds = stringList(body.targetIds, 'Agent', true)
    const result = await scanTargets({ home, repositoryRoot, targetIds })
    const { candidates, warnings, issues, targets } = result
    const [resources, settings, syncPolicy] = await Promise.all([
      listResources(),
      readSettings(),
      repositoryRoot
        ? readSyncPolicy(repositoryRoot)
        : Promise.resolve(EMPTY_SYNC_POLICY),
    ])
    const { bindings = [], localSnapshot } = settings
    const { snapshot, changes, removed } = compareLocalSnapshot(
      localSnapshot,
      result,
    )
    const compared = compareResources(
      inboundCandidates(candidates, resources, bindings, targets),
      resources,
    )
    const components = resources.flatMap((plugin) =>
      (plugin.components ?? []).map((resource) => ({ plugin, resource })),
    )
    const targetById = new Map(targets.map((target) => [target.id, target]))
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
        )
          candidate.status = 'same'
        else if (related.length) {
          candidate.status = 'conflict'
          candidate.componentConflict = [
            ...new Set([
              ...(candidate.componentConflict ?? []),
              ...related.map((item) => item.plugin.name),
            ]),
          ]
        }
      }
      if (candidate.status === 'new' && candidate.componentConflict?.length)
        candidate.status = 'conflict'
      candidate.resource = raw
      if (localSnapshot || candidate.status !== 'same')
        candidate.localChange = changes.get(candidate.id)
    })
    const availableKeys = new Set([
      ...resources.map(keyOf),
      ...components.map(
        ({ plugin, resource }) => keyOf(plugin) + '/' + keyOf(resource),
      ),
    ])
    const missingBindings = bindings.filter((b) => {
      if (!availableKeys.has(b.key)) return false
      if (
        !isResourceAllowedForTarget(syncPolicy, b.targetId, {
          kind: b.kind,
          id: b.id,
        })
      ) {
        return false
      }
      const pluginMatch = /^plugin:([^/]+)\//u.exec(b.key)
      if (
        pluginMatch &&
        !isResourceAllowedForTarget(syncPolicy, b.targetId, {
          kind: 'plugin',
          id: pluginMatch[1],
        })
      ) {
        return false
      }
      return (
        targets.some((t) => t.id === b.targetId) &&
        !issues.some((i) => i.targetId === b.targetId && i.kind === b.kind) &&
        !candidates.some(
          (c) =>
            (c.readers?.includes(b.targetId) || c.targetId === b.targetId) &&
            c.resource.kind === b.kind &&
            c.resource.id === b.id,
        )
      )
    })
    const missing = missingBindings.map(({ key, targetId, kind, name }) => ({
      key,
      targetId,
      kind,
      name,
    }))
    const localRemovals = removed.map((item) => {
      const binding = bindings.find(
        (b) =>
          b.targetId === item.targetId &&
          b.kind === item.kind &&
          b.id === item.resourceId,
      )
      return binding && availableKeys.has(binding.key)
        ? { ...item, key: binding.key }
        : item
    })
    if (!localSnapshot)
      localRemovals.push(
        ...missingBindings.map(
          ({ id: resourceId, key, targetId, kind, name }) => ({
            resourceId,
            key,
            targetId,
            kind,
            name,
          }),
        ),
      )

    if (
      body.record === true &&
      (!localSnapshot || changes.size || removed.length)
    )
      await saveSettings({ ...settings, localSnapshot: snapshot })

    return {
      ...compared,
      candidates: compared.candidates.map((candidate) => ({
        ...candidate,
        resource: slimCandidateResource(candidate.resource),
      })),
      missing,
      localChanges: { removed: localRemovals },
      targets: targets.map(({ id, name }) => ({ id, name })),
      warnings,
      issues,
    }
  }

  return { scan }
}
