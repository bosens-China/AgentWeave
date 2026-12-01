import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Collapse,
  Checkbox,
  Empty,
  Modal,
  Spin,
} from 'antd'
import { InfoCircleOutlined, LinkOutlined } from '@ant-design/icons'
import { conflictingWrites, isSubsetOfConfirmed } from '@agentweave/protocol'
import type {
  ResourceKind,
  SyncMode,
  SyncPlan,
  Target,
  TargetSyncStatus,
} from '@agentweave/protocol'
import { errorMessage, request } from '../../lib/api'
import { resourceKinds } from '../../lib/resource-kinds'
import { Warnings } from '../../components/shared'
import {
  modeOf,
  summarizeTargetStatus,
  syncArgsFor,
  type SyncRequest,
  type TargetStatusSummary,
} from './sync-shared'
import { PlanNotices, PlanRisks, ReconcileHint } from './sync-plan-details'
import { PlanChanges, PluginDeliveries } from './plan-changes'
import { SyncTargetPicker } from './sync-target-picker'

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

export function SyncDialog({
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
          const summary = summarizeTargetStatus(
            target,
            scope,
            statusByTarget.get(target.id),
          )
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
    generation: number
    rows: TargetPreview[] | null
  }>({ requestKey: '', generation: 0, rows: null })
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
      setPreviewState({ requestKey, generation, rows })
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

  const busy = previewing || applying
  const title = reconcile
    ? scope.targetId
      ? `整类对齐 · ${nameOf(scope.targetId)}`
      : scope.all
        ? '全量对齐中央仓库'
        : '对齐并清理'
    : scope.targetId
      ? `整类同步 · ${nameOf(scope.targetId)}`
      : scope.keys && scope.keys.length > 1
        ? `批量分发 ${scope.keys.length} 项资源`
        : '分发资源'

  const okText = reconcile
    ? actionablePreviews.length > 1
      ? `确认对齐 ${actionablePreviews.length} 个平台`
      : '确认对齐'
    : scope.targetId
      ? '确认同步'
      : actionablePreviews.length > 1
        ? `确认分发到 ${actionablePreviews.length} 个平台`
        : '确认分发'

  return (
    <Modal
      open
      width={720}
      title={title}
      onCancel={onClose}
      onOk={apply}
      okText={okText}
      cancelText="取消"
      confirmLoading={applying}
      okButtonProps={{
        disabled:
          busy ||
          !selectedIds.length ||
          hasPreviewError ||
          !previews ||
          actionablePreviews.length === 0,
      }}
      closable={!applying}
      mask={{ closable: !applying }}
      keyboard={!applying}
      cancelButtonProps={{ disabled: applying }}
    >
      {collisions.length > 0 && (
        <Alert
          type="error"
          showIcon
          title="多个目标对同一位置的写入不同"
          description={collisions.join('、')}
        />
      )}
      {!scope.targetId && (
        <SyncTargetPicker
          scope={scope}
          eligible={eligible}
          summaries={summaries}
          selectedIds={selectedIds}
          disabled={applying}
          onChange={setSelectedIds}
        />
      )}

      {previewing && (
        <div className="flex items-center justify-center gap-2 py-8 text-muted text-sm">
          <Spin size="small" />
          <span>正在实时预览变更…</span>
        </div>
      )}

      {!previewing && !selectedIds.length && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="请选择至少一个目标平台以预览变更"
          className="my-6"
        />
      )}

      {!previewing && previews && (
        <div className="flex flex-col gap-4 max-h-[48vh] overflow-y-auto pr-1">
          {previews.map(({ targetId, targetName, plan }) => {
            const decision = decisions[targetId] ?? {}
            const update = (patch: typeof decision) =>
              setDecisions((old) => ({
                ...old,
                [targetId]: { ...old[targetId], ...patch },
              }))
            const choices = [
              ...new Set([
                ...(plan?.choices ?? []),
                ...(decision.preferComponents ?? []),
              ]),
            ]
            return (
              <div key={targetId} className="flex flex-col gap-1">
                {plan?.sharedCleanupPaths?.length || decision.cleanShared ? (
                  <Checkbox
                    checked={!!decision.cleanShared}
                    onChange={(e) => update({ cleanShared: e.target.checked })}
                  >
                    {targetName} · 清理预览中的共享资源
                  </Checkbox>
                ) : null}
                {(plan?.notices?.some(
                  (n) =>
                    n.reason === 'providedByPlugin' &&
                    n.path &&
                    (!n.retained ||
                      (n.retained === 'shared' && n.affectedTargets?.length)),
                ) ||
                  decision.cleanDuplicates) && (
                  <Checkbox
                    checked={!!decision.cleanDuplicates}
                    onChange={(e) =>
                      update({ cleanDuplicates: e.target.checked })
                    }
                  >
                    {targetName} · 清理插件已提供的相同独立副本
                  </Checkbox>
                )}
                {choices.map((key) => (
                  <Checkbox
                    key={key}
                    checked={decision.preferComponents?.includes(key) ?? false}
                    onChange={(e) => {
                      const leaf = key.includes('/')
                        ? key.slice(key.lastIndexOf('/'))
                        : undefined
                      const next = (decision.preferComponents ?? []).filter(
                        (k) => (leaf ? !k.endsWith(leaf) : k !== key),
                      )
                      update({
                        preferComponents: e.target.checked
                          ? [...next, key]
                          : next,
                      })
                    }}
                  >
                    {targetName} · 采用 {key} 的版本
                  </Checkbox>
                ))}
              </div>
            )
          })}
          {previews.some(({ plan }) => plan?.piOverridePath) && (
            <Alert
              type="warning"
              showIcon
              title="Pi 存在优先读取的自定义指令"
              description={
                <div className="flex flex-col gap-2">
                  Pi 会优先读取
                  AGENTS.override.md；默认保留该文件，仍将指令分发到 AGENTS.md。
                  <Checkbox
                    checked={removePiOverride}
                    onChange={(event) =>
                      setRemovePiOverride(event.target.checked)
                    }
                  >
                    删除 Pi 的 AGENTS.override.md（将在变更列表中预览）
                  </Checkbox>
                </div>
              }
            />
          )}
          {(reconcile || totalDeletes > 0 || hintedPreviews.length > 0) && (
            <Collapse
              size="small"
              items={[
                {
                  key: 'hints',
                  label: (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[var(--aw-text-secondary)]">
                      <InfoCircleOutlined className="text-[var(--aw-kind-instructions-fg)]" />
                      分发提示（{hintCount}
                      {totalDeletes > 0 ? ` · 含 ${totalDeletes} 项删除` : ''}）
                    </span>
                  ),
                  children: (
                    <div className="flex flex-col gap-3">
                      {reconcile && (
                        <ReconcileHint
                          kinds={(() => {
                            const supported = [
                              ...new Set(
                                previews.flatMap(({ kinds }) => kinds),
                              ),
                            ]
                            return (
                              supported.length ? supported : scope.kinds
                            ).map((kind) => resourceKinds[kind].label)
                          })()}
                        />
                      )}
                      {totalDeletes > 0 && (
                        <Alert
                          type="error"
                          showIcon
                          title={`将从目标 Agent 中删除 ${totalDeletes} 项资源`}
                          description={
                            unregisterCount > 0
                              ? `其中 ${unregisterCount} 项仅取消加载注册（不删除本地文件）。请核对下方的变更列表，再确认同步。`
                              : '请核对下方的变更列表，再确认同步。'
                          }
                        />
                      )}
                      {hintedPreviews.map(({ targetId, targetName, plan }) =>
                        plan ? (
                          <div key={targetId} className="flex flex-col gap-2">
                            {previews.length > 1 && (
                              <div className="text-xs font-medium text-[var(--aw-text)]">
                                {targetName}
                              </div>
                            )}
                            <Warnings warnings={plan.warnings} />
                            {(plan.affectedTargets?.length ?? 0) > 1 && (
                              <Alert
                                title="使用共享配置"
                                type="info"
                                showIcon
                                icon={<LinkOutlined />}
                                description={plan.affectedTargets
                                  .map(nameOf)
                                  .join('、')}
                              />
                            )}
                            <PlanRisks plan={plan} />
                            <PlanNotices notices={plan.notices} />
                          </div>
                        ) : null,
                      )}
                    </div>
                  ),
                },
              ]}
            />
          )}
          {previews.map(({ targetId, targetName, mode, plan, error }) => (
            <div key={targetId} className="flex flex-col gap-2">
              {previews.length > 1 && (
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-sm">{targetName}</strong>
                  <span className="text-xs text-muted">
                    {error
                      ? '预览失败'
                      : plan?.changes.length
                        ? `${plan.changes.length} 项变更`
                        : plan?.tracking
                          ? '仅更新分发记录'
                          : '无文件变更'}
                  </span>
                </div>
              )}
              {plan && <PluginDeliveries plan={plan} />}
              {error ? (
                <Alert
                  type="error"
                  showIcon
                  title={`无法预览 ${targetName} 的同步变更`}
                  description={error}
                  action={
                    <Button
                      size="small"
                      onClick={() => setRetryCount((n) => n + 1)}
                    >
                      重试
                    </Button>
                  }
                />
              ) : (
                plan &&
                (plan.changes.length > 0 ? (
                  <PlanChanges plan={plan} targetId={targetId} />
                ) : (plan.notices?.length ?? 0) > 0 ? (
                  <div className="px-1 py-2 text-xs text-[var(--aw-text-muted)]">
                    {plan.tracking ? '应用后将记录组件来源。' : '无文件变更。'}
                    其他说明见上方「分发提示」。
                  </div>
                ) : (
                  mode === 'reconcile' && (
                    <Alert
                      type="success"
                      showIcon
                      title={
                        plan.tracking
                          ? '应用后将记录组件来源'
                          : '没有需要写入的文件'
                      }
                    />
                  )
                ))
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}
