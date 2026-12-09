import { Alert, Checkbox, Empty, Modal, Spin } from 'antd'
import type { Target, TargetSyncStatus } from '@agentweave/protocol'
import type { SyncRequest } from '../sync-shared'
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
    setRetryCount,
    previewing,
    previews,
    nameOf,
    collisions,
    hasPreviewError,
    totalDeletes,
    actionablePreviews,
    apply,
  } = useSyncDialog({ scope, targets, syncStatuses, onClose, onDone })

  const busy = previewing || applying
  const isInstructions =
    scope.kinds.length === 1 && scope.kinds[0] === 'instructions'
  const title = scope.targetId
    ? isInstructions
      ? `分发全局规则到 ${nameOf(scope.targetId)}`
      : `同步到 ${nameOf(scope.targetId)}`
    : isInstructions
      ? '批量分发全局规则'
      : scope.all
        ? '同步全部资源'
        : scope.keys && scope.keys.length > 1
          ? `分发 ${scope.keys.length} 项资源`
          : '分发资源'

  const okText =
    actionablePreviews.length > 1
      ? `确认同步到 ${actionablePreviews.length} 个平台`
      : '确认同步'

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
            const showCleanShared = Boolean(
              plan?.sharedCleanupPaths?.length || decision.cleanShared,
            )
            const showCleanDuplicates = Boolean(
              plan?.notices?.some(
                (n) =>
                  n.reason === 'providedByPlugin' &&
                  n.path &&
                  (!n.retained ||
                    (n.retained === 'shared' && n.affectedTargets?.length)),
              ) || decision.cleanDuplicates,
            )
            if (!showCleanShared && !showCleanDuplicates && !choices.length)
              return null
            return (
              <div key={targetId} className="flex flex-col gap-1">
                {showCleanShared && (
                  <Checkbox
                    checked={!!decision.cleanShared}
                    onChange={(e) => update({ cleanShared: e.target.checked })}
                  >
                    {targetName} · 清理预览中的共享资源
                  </Checkbox>
                )}
                {showCleanDuplicates && (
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
          {previews.some(({ plan }) =>
            plan?.warnings.some((warning) => warning.includes('新增 MCP')),
          ) && (
            <Alert
              type="warning"
              showIcon
              title="本次插件更新包含新增 MCP 服务"
              description={previews
                .flatMap(({ plan }) =>
                  (plan?.warnings ?? []).filter((warning) =>
                    warning.includes('新增 MCP'),
                  ),
                )
                .join('；')}
            />
          )}
          {totalDeletes > 0 && (
            <Alert
              type="warning"
              showIcon
              title={`预览包含 ${totalDeletes} 项删除或取消注册，请确认表格中的操作`}
            />
          )}
          {!isInstructions &&
            previews.some(({ plan }) =>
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
