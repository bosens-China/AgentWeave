import { Alert, Checkbox, Empty, Modal, Spin, Tag } from 'antd'
import type { Target, TargetSyncStatus } from '@agentweave/protocol'
import { OperationProgressList } from '../../../components/operation-progress'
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
    progressSteps,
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
  const allSkillConflicts =
    previews?.flatMap(({ plan }) => plan?.skillConflicts ?? []) ?? []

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
          {progressSteps.length > 0 && (
            <OperationProgressList steps={progressSteps} title="同步执行进度" />
          )}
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
              decision.cleanDuplicates ||
              plan?.warnings.some((warning) =>
                warning.includes('清理重复副本'),
              ),
            )
            if (!showCleanShared && !showCleanDuplicates && !choices.length)
              return null
            return (
              <div key={targetId} className="flex flex-col gap-1">
                {showCleanShared && (
                  <Checkbox
                    disabled={applying}
                    checked={!!decision.cleanShared}
                    onChange={(e) => update({ cleanShared: e.target.checked })}
                  >
                    {targetName} · 清理预览中的共享资源
                  </Checkbox>
                )}
                {showCleanDuplicates && (
                  <Checkbox
                    disabled={applying}
                    checked={!!decision.cleanDuplicates}
                    onChange={(e) =>
                      update({ cleanDuplicates: e.target.checked })
                    }
                  >
                    {targetName} · 清理私有目录撞名重复 Skill 副本（保留共享池
                    Skill）
                  </Checkbox>
                )}
                {choices.map((key) => (
                  <Checkbox
                    key={key}
                    disabled={applying}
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
          {allSkillConflicts.length > 0 && (
            <Alert
              type="warning"
              showIcon
              title={`检测到 ${allSkillConflicts.length} 项插件 Skill 与本机散装 Skill 同名冲突（默认保留）`}
              description={
                <div className="flex flex-col gap-1.5 text-xs">
                  {allSkillConflicts.map((conflict) => (
                    <div
                      key={`${conflict.targetId}:${conflict.pluginName}:${conflict.skillId}:${conflict.shadowedByPath}`}
                      className="flex flex-col gap-0.5"
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium">
                          {conflict.targetName} · 插件 {conflict.pluginName} ·{' '}
                          {conflict.skillName}
                        </span>
                        <Tag
                          variant="filled"
                          color={conflict.sameContent ? 'default' : 'orange'}
                          className="m-0! text-[11px]"
                        >
                          {conflict.sameContent ? '内容一致' : '内容不同'}
                        </Tag>
                        {conflict.isSymlink && (
                          <Tag
                            variant="filled"
                            color="purple"
                            className="m-0! text-[11px]"
                          >
                            外部软链接
                          </Tag>
                        )}
                      </div>
                      <div className="font-mono text-[var(--aw-text-muted)] wrap-anywhere">
                        {conflict.shadowedByPath}
                        {conflict.symlinkTarget
                          ? ` → ${conflict.symlinkTarget}`
                          : ''}
                      </div>
                    </div>
                  ))}
                  <div className="text-[var(--aw-text-muted)]">
                    默认保留本机散装目录文件，不会自动删除；如需移除私有目录中的重复副本，可勾选上方清理选项。
                  </div>
                </div>
              }
            />
          )}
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
