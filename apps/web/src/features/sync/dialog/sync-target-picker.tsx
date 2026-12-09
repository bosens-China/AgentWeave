import { Button, Checkbox, Empty, Tag } from 'antd'
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
} from '@ant-design/icons'
import type { Target } from '@agentweave/protocol'
import { resourceKinds } from '../../../lib/resource-kinds'
import {
  scopeForTarget,
  canSelectTarget,
  type SyncRequest,
  type TargetStatusSummary,
} from '../sync-shared'

export function SyncTargetPicker({
  scope,
  eligible,
  summaries,
  selectedIds,
  disabled,
  onChange,
}: {
  scope: SyncRequest
  eligible: Target[]
  summaries: Map<string, TargetStatusSummary>
  selectedIds: string[]
  disabled: boolean
  onChange: (next: string[]) => void
}) {
  const canSelect = (target: Target) =>
    canSelectTarget(scope, summaries.get(target.id))
  const selectable = eligible.filter(canSelect)
  const allSelected =
    selectable.length > 0 &&
    selectable.every(({ id }) => selectedIds.includes(id))
  const pendingIds = eligible
    .filter((target) => {
      const summary = summaries.get(target.id)
      return (
        summary &&
        (summary.missing > 0 || summary.outdated > 0 || summary.extras > 0)
      )
    })
    .map(({ id }) => id)

  function toggleTarget(id: string) {
    onChange(
      selectedIds.includes(id)
        ? selectedIds.filter((item) => item !== id)
        : [...selectedIds, id],
    )
  }

  return (
    <div className="mb-4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-sm font-medium">选择目标 Agent</span>
        {eligible.length > 1 && (
          <div className="flex items-center gap-3">
            {pendingIds.length > 0 && pendingIds.length < selectable.length && (
              <Button
                type="link"
                size="small"
                className="p-0! h-auto! text-xs"
                disabled={disabled}
                onClick={() => onChange(pendingIds)}
              >
                仅选待处理（{pendingIds.length}）
              </Button>
            )}
            <Button
              type="link"
              size="small"
              className="p-0! h-auto! text-xs"
              disabled={disabled || selectable.length === 0}
              onClick={() =>
                onChange(allSelected ? [] : selectable.map(({ id }) => id))
              }
            >
              {allSelected ? '清空' : `全选（${selectable.length}）`}
            </Button>
          </div>
        )}
      </div>
      {eligible.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无支持此类资源的本机 Agent"
          className="my-4"
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {eligible.map((target) => {
            const checked = selectedIds.includes(target.id)
            const unavailable = !canSelect(target)
            const summary = summaries.get(target.id)
            const pending = summary
              ? summary.missing + summary.outdated + summary.extras
              : 0
            const { skippedKinds } = scopeForTarget(scope, target)
            const content = (
              <span className="inline-flex items-center gap-2.5 min-w-0">
                {!unavailable && (
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    className="pointer-events-none"
                  />
                )}
                <span className="min-w-0">
                  <span className="block font-medium text-sm truncate text-[var(--ant-color-text)]">
                    {target.name}
                  </span>
                  {skippedKinds.length > 0 && (
                    <span className="block text-xs text-muted truncate">
                      自动跳过：
                      {skippedKinds
                        .map((kind) => resourceKinds[kind].label)
                        .join('、')}
                    </span>
                  )}
                </span>
              </span>
            )
            const cardClass =
              'flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-solid text-left'
            if (unavailable)
              return (
                <div
                  key={target.id}
                  className={`${cardClass} border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)]`}
                >
                  {content}
                  <Tag
                    variant="filled"
                    color="success"
                    icon={<CheckCircleOutlined />}
                    className="m-0! text-xs"
                  >
                    已一致
                  </Tag>
                </div>
              )
            return (
              <button
                key={target.id}
                type="button"
                disabled={disabled}
                onClick={() => toggleTarget(target.id)}
                className={`${cardClass} cursor-pointer transition-colors ${checked ? 'border-[var(--ant-color-primary)] bg-[var(--ant-color-primary-bg)]' : 'border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)] hover:border-[var(--ant-color-border)]'}`}
              >
                {content}
                {!target.detected ? (
                  <Tag
                    variant="filled"
                    color="default"
                    className="m-0! text-xs"
                  >
                    未检测到
                  </Tag>
                ) : summary?.known && pending > 0 ? (
                  <Tag
                    variant="filled"
                    color="warning"
                    icon={<ExclamationCircleOutlined />}
                    className="m-0! text-xs"
                  >
                    {pending} 项待处理
                  </Tag>
                ) : summary?.known && summary.synced > 0 ? (
                  <Tag
                    variant="filled"
                    color="success"
                    icon={<CheckCircleOutlined />}
                    className="m-0! text-xs"
                  >
                    已同步
                  </Tag>
                ) : null}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
