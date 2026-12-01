import { useMemo } from 'react'
import type {
  Overview,
  ResourceKind,
  ResourceTargetStatus,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { resourceKey } from '../../lib/api'

export type StatusTab = 'pending' | 'synced' | 'all'

export function useAgentResources({
  target,
  data,
  targetStatus,
  kindFilter,
  statusTab,
}: {
  target: Target | null
  data: Overview
  targetStatus?: TargetSyncStatus
  kindFilter: ResourceKind | 'all'
  statusTab: StatusTab
}) {
  const supportedResources = useMemo(
    () =>
      target
        ? data.resources.filter((r) =>
            (target.deliveryKinds ?? target.kinds).includes(r.kind),
          )
        : [],
    [data.resources, target],
  )

  const items = useMemo(
    () =>
      supportedResources.map((resource) => {
        const key = resourceKey(resource)
        const status: ResourceTargetStatus =
          targetStatus?.statuses[key] ?? 'missing'
        return { resource, key, status }
      }),
    [supportedResources, targetStatus],
  )

  const pendingItems = useMemo(
    () =>
      items.filter(
        ({ status }) =>
          status === 'missing' || status === 'outdated' || status === 'error',
      ),
    [items],
  )
  const scopedPending = useMemo(
    () =>
      kindFilter === 'all'
        ? pendingItems
        : pendingItems.filter(({ resource }) => resource.kind === kindFilter),
    [pendingItems, kindFilter],
  )
  const syncedCount = items.length - pendingItems.length
  const extras = targetStatus?.extras ?? []
  const protectedItems = targetStatus?.protected ?? []
  const providedMap = targetStatus?.providedByPlugin ?? {}
  const conflictMap = targetStatus?.pluginConflicts ?? {}
  const reconcileKinds =
    kindFilter === 'all'
      ? (target?.deliveryKinds ?? target?.kinds ?? [])
      : [kindFilter]
  const needsReconcile = scopedPending.length > 0 || extras.length > 0

  const visible = useMemo(
    () =>
      items.filter(({ resource, status }) => {
        if (kindFilter !== 'all' && resource.kind !== kindFilter) return false
        if (statusTab === 'pending')
          return (
            status === 'missing' || status === 'outdated' || status === 'error'
          )
        if (statusTab === 'synced') return status === 'synced'
        return true
      }),
    [items, kindFilter, statusTab],
  )

  return {
    items,
    pendingItems,
    scopedPending,
    syncedCount,
    extras,
    protectedItems,
    providedMap,
    conflictMap,
    reconcileKinds,
    needsReconcile,
    visible,
  }
}
