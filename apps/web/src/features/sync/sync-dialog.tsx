import { Alert, Button, Collapse, Checkbox, Empty, Modal, Spin } from 'antd'
import { InfoCircleOutlined, LinkOutlined } from '@ant-design/icons'
import type { Target, TargetSyncStatus } from '@agentweave/protocol'
import { resourceKinds } from '../../lib/resource-kinds'
import { Warnings } from '../../components/shared'
import type { SyncRequest } from './sync-shared'
import { useSyncDialog } from './use-sync-dialog'
import { PlanNotices, PlanRisks, ReconcileHint } from './sync-plan-details'
import { PlanChanges, PluginDeliveries } from './plan-changes'
import { SyncTargetPicker } from './sync-target-picker'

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
  const {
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
  } = useSyncDialog({ scope, targets, syncStatuses, onClose, onDone })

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
