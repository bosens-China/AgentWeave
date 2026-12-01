import { Alert, Checkbox, Empty, Modal, Spin } from 'antd'
import type { Target, TargetSyncStatus } from '@agentweave/protocol'
import type { SyncRequest } from './sync-shared'
import { useSyncDialog } from './use-sync-dialog'
import { SyncPreviewTable } from './sync-preview-table'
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
    actionablePreviews,
    reconcile,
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
                  Pi 优先读取 AGENTS.override.md；默认保留。
                  <Checkbox
                    checked={removePiOverride}
                    onChange={(event) =>
                      setRemovePiOverride(event.target.checked)
                    }
                  >
                    删除 AGENTS.override.md
                  </Checkbox>
                </div>
              }
            />
          )}
          {totalDeletes > 0 && (
            <Alert
              type="warning"
              showIcon
              title={`预览包含 ${totalDeletes} 项删除或取消注册，请确认表格中的操作`}
            />
          )}
          {previews.some(({ plan }) =>
            plan?.changes.some((change) => change.localRisk),
          ) && (
            <Alert
              type="warning"
              showIcon
              title="本地内容可能被覆盖或删除，请核对表格中的风险标记"
              description="如需保留，请先在本机发现中导入。"
            />
          )}
          <SyncPreviewTable
            previews={previews}
            nameOf={nameOf}
            onRetry={() => setRetryCount((n) => n + 1)}
          />
        </div>
      )}
    </Modal>
  )
}
