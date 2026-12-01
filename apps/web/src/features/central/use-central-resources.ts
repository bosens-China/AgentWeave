import { useMemo } from 'react'
import type {
  GithubSource,
  Overview,
  ResourceKind,
  ResourceTargetStatus,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { resourceKey } from '../../lib/api'

export type AccessFilter =
  | 'all'
  | 'unlinked'
  | 'missing'
  | 'outdated'
  | 'synced'

function matchesAccess(
  status: ResourceTargetStatus | undefined,
  filter: AccessFilter,
) {
  if (filter === 'all') return true
  if (!status) return false
  if (filter === 'unlinked')
    return status === 'missing' || status === 'outdated' || status === 'error'
  return status === filter
}

function updatedAtMs(value?: string) {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

export function useCentralResources({
  kind,
  data,
  syncStatuses,
  query,
  platformFilter,
  accessFilter,
}: {
  kind: ResourceKind
  data: Overview
  syncStatuses: TargetSyncStatus[]
  query: string
  platformFilter: string
  accessFilter: AccessFilter
}) {
  const detectedTargets = useMemo(
    () => data.targets.filter((t) => t.detected),
    [data.targets],
  )
  const supportedTargets = useMemo(
    () =>
      detectedTargets.filter((t) =>
        (t.deliveryKinds ?? t.kinds).includes(kind),
      ),
    [detectedTargets, kind],
  )
  const syncByTarget = useMemo(
    () => new Map(syncStatuses.map((item) => [item.targetId, item])),
    [syncStatuses],
  )
  const sourceByKey = useMemo(() => {
    const map = new Map<string, GithubSource>()
    for (const source of data.sources)
      for (const key of source.keys) if (!map.has(key)) map.set(key, source)
    return map
  }, [data.sources])

  const kindResources = useMemo(
    () => data.resources.filter((resource) => resource.kind === kind),
    [data.resources, kind],
  )

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return kindResources
      .filter((resource) => {
        const key = resourceKey(resource)
        if (platformFilter !== 'all') {
          const st = syncByTarget.get(platformFilter)?.statuses[key]
          if (!matchesAccess(st, accessFilter)) return false
        } else if (accessFilter !== 'all' && supportedTargets.length) {
          const statuses = supportedTargets.map(
            (target) => syncByTarget.get(target.id)?.statuses[key],
          )
          if (accessFilter === 'synced') {
            if (!statuses.every((s) => s === 'synced')) return false
          } else if (!statuses.some((s) => matchesAccess(s, accessFilter))) {
            return false
          }
        }
        if (!keyword) return true
        const meta = data.resourceMeta[key]
        return [
          resource.name,
          resource.id,
          meta?.description,
          meta?.author,
          meta?.version,
          meta?.mcpEndpoint,
          ...(resource.tags ?? []),
        ].some((value) => value?.toLowerCase().includes(keyword))
      })
      .sort((a, b) => {
        const timeDiff =
          updatedAtMs(data.resourceUpdatedAt?.[resourceKey(b)]) -
          updatedAtMs(data.resourceUpdatedAt?.[resourceKey(a)])
        return timeDiff !== 0 ? timeDiff : a.name.localeCompare(b.name)
      })
  }, [
    kindResources,
    query,
    platformFilter,
    accessFilter,
    supportedTargets,
    syncByTarget,
    data.resourceMeta,
    data.resourceUpdatedAt,
  ])

  return {
    detectedTargets,
    supportedTargets,
    syncByTarget,
    sourceByKey,
    kindResources,
    visible,
  }
}
