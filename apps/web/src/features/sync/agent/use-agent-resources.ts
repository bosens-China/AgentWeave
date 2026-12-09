import { isPendingStatus } from '@agentweave/protocol'
import { useMemo } from 'react'
import type {
  Overview,
  ResourceKind,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { resourceKey } from '../../../lib/api'

export type StatusTab = 'pending' | 'error' | 'partial' | 'synced' | 'all'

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
        ? data.resources.filter(
            (r) =>
              r.kind !== 'instructions' &&
              (target.deliveryKinds ?? target.kinds).includes(r.kind),
          )
        : [],
    [data.resources, target],
  )

  const items = useMemo(
    () =>
      supportedResources.flatMap((resource) => {
        const key = resourceKey(resource)
        const status = targetStatus?.statuses[key]
        return status ? [{ resource, key, status }] : []
      }),
    [supportedResources, targetStatus],
  )

  const pendingItems = useMemo(
    () => items.filter(({ status }) => isPendingStatus(status)),
    [items],
  )
  const scopedPending = useMemo(
    () =>
      kindFilter === 'all'
        ? pendingItems
        : pendingItems.filter(({ resource }) => resource.kind === kindFilter),
    [pendingItems, kindFilter],
  )
  const syncedCount = items.filter(({ status }) => status === 'synced').length
  const errorCount = items.filter(({ status }) => status === 'error').length
  const partialCount = items.filter(({ status }) => status === 'partial').length
  const extras = (targetStatus?.extras ?? []).filter(
    (item) => item.kind !== 'instructions',
  )
  const protectedItems = targetStatus?.protected ?? []
  const providedMap = targetStatus?.providedByPlugin ?? {}
  const conflictMap = targetStatus?.pluginConflicts ?? {}
  const reconcileKinds =
    kindFilter === 'all'
      ? (target?.deliveryKinds ?? target?.kinds ?? []).filter(
          (k) => k !== 'instructions',
        )
      : [kindFilter]
  const needsReconcile =
    scopedPending.some(({ status }) => status !== 'error') || extras.length > 0

  const visible = useMemo(
    () =>
      items.filter(({ resource, status }) => {
        if (kindFilter !== 'all' && resource.kind !== kindFilter) return false
        if (statusTab === 'pending') return isPendingStatus(status)
        if (statusTab !== 'all') return status === statusTab
        return true
      }),
    [items, kindFilter, statusTab],
  )

  return {
    items,
    hasCompleteStatus:
      Boolean(targetStatus) && items.length === supportedResources.length,
    pendingItems,
    scopedPending,
    syncedCount,
    partialCount,
    errorCount,
    extras,
    protectedItems,
    providedMap,
    conflictMap,
    reconcileKinds,
    needsReconcile,
    visible,
  }
}
