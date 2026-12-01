import { useEffect, useMemo, useRef, useState } from 'react'
import { App } from 'antd'
import { conflictingWrites, isSubsetOfConfirmed } from '@agentweave/protocol'
import type {
  ResourceKind,
  SyncMode,
  SyncPlan,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { errorMessage, request } from '../../lib/api'
import {
  modeOf,
  summarizeTargetStatus,
  syncArgsFor,
  type SyncRequest,
  type TargetStatusSummary,
} from './sync-shared'

function hasHints(plan: SyncPlan) {
  return (
    plan.warnings.length > 0 ||
    (plan.affectedTargets?.length ?? 0) > 1 ||
    plan.changes.some((change) => change.localRisk) ||
    (plan.notices?.length ?? 0) > 0
  )
}

type TargetPreview = {
  targetId: string
  targetName: string
  kinds: ResourceKind[]
  mode: SyncMode
  keys?: string[]
  plan?: SyncPlan
  error?: string
}

export function useSyncDialog({
  scope,
  targets,
  syncStatuses,
  onClose,
  onDone,
}: {
  scope: SyncRequest
  targets: Target[]
  syncStatuses: TargetSyncStatus[]
  onClose: () => void
  onDone: () => void | Promise<void>
}) {
  const { message } = App.useApp()
  const statusByTarget = useMemo(
    () => new Map(syncStatuses.map((item) => [item.targetId, item])),
    [syncStatuses],
  )
  const eligible = useMemo(
    () =>
      targets.filter(
        (target) =>
          target.detected &&
          scope.kinds.some((kind) =>
            (target.deliveryKinds ?? target.kinds).includes(kind),
          ),
      ),
    [targets, scope.kinds],
  )
  const summaries = useMemo(() => {
    const map = new Map<string, TargetStatusSummary>()
    for (const target of eligible)
      map.set(
        target.id,
        summarizeTargetStatus(target, scope, statusByTarget.get(target.id)),
      )
    return map
  }, [eligible, scope, statusByTarget])

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (scope.targetId) return [scope.targetId]
    if (scope.preselectTargetIds?.length) {
      const allowed = new Set(eligible.map(({ id }) => id))
      const preselected = scope.preselectTargetIds.filter((id) =>
        allowed.has(id),
      )
      if (preselected.length) return preselected
    }
    if (syncStatuses.length > 0) {
      return eligible
        .filter((target) => {
          const summary = summaries.get(target.id)!
          return (
            !summary.known ||
            summary.missing > 0 ||
            summary.outdated > 0 ||
            summary.error > 0
          )
        })
        .map(({ id }) => id)
    }
    return eligible.map(({ id }) => id)
  })
  const [applying, setApplying] = useState(false)
  const [decisions, setDecisions] = useState<
    Record<
      string,
      {
        cleanShared?: boolean
        cleanDuplicates?: boolean
        preferComponents?: string[]
      }
    >
  >({})
  const [removePiOverride, setRemovePiOverride] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const [previewState, setPreviewState] = useState<{
    requestKey: string
    rows: TargetPreview[] | null
  }>({ requestKey: '', rows: null })
  const generationRef = useRef(0)

  const requestKey = useMemo(() => {
    if (!selectedIds.length) return ''
    return JSON.stringify({
      selectedIds,
      targetId: scope.targetId,
      kinds: scope.kinds,
      keys: scope.keys,
      targetKinds: selectedIds.map(
        (id) => targets.find((t) => t.id === id)?.kinds ?? [],
      ),
      decisions,
      retryCount,
      removePiOverride,
    })
  }, [
    selectedIds,
    scope.targetId,
    scope.kinds,
    scope.keys,
    decisions,
    targets,
    retryCount,
    removePiOverride,
  ])

  const previewing =
    Boolean(requestKey) && previewState.requestKey !== requestKey
  const previews =
    requestKey && previewState.requestKey === requestKey
      ? previewState.rows
      : null

  const nameOf = (id: string) =>
    targets.find((target) => target.id === id)?.name ?? id

  useEffect(() => {
    if (!requestKey) return undefined
    const controller = new AbortController()
    const generation = generationRef.current + 1
    generationRef.current = generation
    Promise.allSettled(
      selectedIds.map(async (targetId): Promise<TargetPreview> => {
        const target = targets.find((item) => item.id === targetId)
        if (!target) throw new Error(`找不到目标平台：${targetId}`)
        const args = syncArgsFor(scope, target)
        const plan = await request(
          'preview-sync',
          {
            ...decisions[targetId],
            targetId,
            kinds: args.kinds,
            mode: args.mode,
            ...(args.keys ? { keys: args.keys } : {}),
            ...(targetId === 'pi' &&
            args.kinds.includes('instructions') &&
            removePiOverride
              ? { removePiOverride: true }
              : {}),
          },
          controller.signal,
        )
        return {
          targetId,
          targetName: target.name,
          kinds: args.kinds,
          mode: args.mode,
          keys: args.keys,
          plan,
        }
      }),
    ).then((settled) => {
      if (controller.signal.aborted || generationRef.current !== generation)
        return
      const rows: TargetPreview[] = settled.map((result, index) => {
        if (result.status === 'fulfilled') return result.value
        const targetId = selectedIds[index]
        const target = targets.find((item) => item.id === targetId)
        const args = target ? syncArgsFor(scope, target) : null
        return {
          targetId,
          targetName: target?.name ?? targetId,
          kinds: args?.kinds ?? [],
          mode: args?.mode ?? modeOf(scope),
          keys: args?.keys,
          error: errorMessage(result.reason),
        }
      })
      setPreviewState({ requestKey, rows })
    })
    return () => controller.abort()
  }, [requestKey, selectedIds, scope, targets, removePiOverride, decisions])

  const collisions = conflictingWrites(
    previews?.flatMap((p) => (p.plan ? [p.plan] : [])) ?? [],
  )
  const hasPreviewError =
    collisions.length > 0 ||
    Boolean(previews?.some((item) => Boolean(item.error)))
  const totalDeletes =
    previews?.reduce(
      (sum, item) =>
        sum +
        (item.plan?.changes.filter(({ action }) => action === 'delete')
          .length ?? 0),
      0,
    ) ?? 0
  const unregisterCount =
    previews?.reduce(
      (sum, item) =>
        sum +
        (item.plan?.changes.filter(
          ({ action, detail }) =>
            action === 'delete' && detail === 'unregister',
        ).length ?? 0),
      0,
    ) ?? 0
  const actionablePreviews =
    previews?.filter(
      (item): item is TargetPreview & { plan: SyncPlan } =>
        item.plan !== undefined &&
        (item.plan.changes.length > 0 || Boolean(item.plan.tracking)),
    ) ?? []
  const reconcile = modeOf(scope) === 'reconcile'
  const hintedPreviews =
    previews?.filter(
      (item): item is TargetPreview & { plan: SyncPlan } =>
        item.plan !== undefined && hasHints(item.plan),
    ) ?? []
  const hintCount =
    hintedPreviews.length + (reconcile ? 1 : 0) + (totalDeletes > 0 ? 1 : 0)

  async function apply() {
    if (!previews || !actionablePreviews.length || hasPreviewError) return
    setApplying(true)
    try {
      const done: string[] = []
      const failed: string[] = []
      for (const {
        targetId,
        targetName,
        kinds,
        mode,
        keys,
        plan,
      } of actionablePreviews) {
        try {
          const args = {
            ...decisions[targetId],
            targetId,
            kinds,
            mode,
            ...(keys ? { keys } : {}),
            ...(targetId === 'pi' &&
            kinds.includes('instructions') &&
            removePiOverride
              ? { removePiOverride: true }
              : {}),
          }
          try {
            await request('apply-sync', { ...args, revision: plan.revision })
          } catch (error) {
            if (!done.length || !errorMessage(error).includes('预览已过期'))
              throw error
            const fresh = await request('preview-sync', args)
            if (!isSubsetOfConfirmed(fresh.changes, plan.changes)) throw error
            if (fresh.changes.length || fresh.tracking)
              await request('apply-sync', { ...args, revision: fresh.revision })
          }
          done.push(targetName)
        } catch (error) {
          failed.push(`${targetName}：${errorMessage(error)}`)
        }
      }
      if (failed.length) {
        if (done.length) {
          message.warning(
            `已分发到 ${done.join('、')}，但 ${failed.length} 个平台失败`,
          )
        }
        message.error(failed.join('；'))
        await onDone()
        setRetryCount((n) => n + 1)
        return
      }
      onClose()
      message.success(
        done.length > 1
          ? `已分发到 ${done.length} 个平台（${done.join('、')}）`
          : scope.targetId
            ? `已同步到 ${done[0] ?? nameOf(scope.targetId)}`
            : `已分发到 ${done[0] ?? ''}`,
      )
      await onDone()
    } catch (error) {
      message.error(errorMessage(error))
    } finally {
      setApplying(false)
    }
  }

  return {
    eligible,
    summaries,
    selectedIds,
    setSelectedIds,
    applying,
    decisions,
    setDecisions,
    removePiOverride,
    setRemovePiOverride,
    setRetryCount,
    previewing,
    previews,
    nameOf,
    collisions,
    hasPreviewError,
    totalDeletes,
    unregisterCount,
    actionablePreviews,
    reconcile,
    hintedPreviews,
    hintCount,
    apply,
  }
}
