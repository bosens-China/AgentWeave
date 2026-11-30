import { Button, Checkbox, Empty, Tag } from 'antd'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  MinusCircleOutlined,
} from '@ant-design/icons'
import type { Target } from '@agentweave/protocol'
import { resourceKinds } from '../../lib/resource-kinds'
import {
  scopeForTarget,
  type SyncRequest,
  type TargetStatusSummary,
} from './sync-shared'

function TargetBadge({ summary }: { summary: TargetStatusSummary }) {
  if (!summary.known) return null
  if (summary.error > 0)
    return (
      <Tag
        variant="filled"
        color="error"
        icon={<CloseCircleOutlined />}
        className="m-0! text-xs"
      >
        检查失败
      </Tag>
    )
  const pending = summary.missing + summary.outdated
  if (pending === 0)
    return (
      <Tag
        variant="filled"
        color="success"
        icon={<CheckCircleOutlined />}
        className="m-0! text-xs"
      >
        已一致
      </Tag>
    )
  if (summary.synced === 0 && summary.outdated === 0 && summary.missing === 1)
    return (
      <Tag
        variant="filled"
        icon={<MinusCircleOutlined />}
        className="m-0! text-xs"
      >
        未安装
      </Tag>
    )
  if (summary.synced === 0 && summary.missing === 0 && summary.outdated === 1)
    return (
      <Tag
        variant="filled"
        color="warning"
        icon={<ExclamationCircleOutlined />}
        className="m-0! text-xs"
      >
        有差异
      </Tag>
    )
  return (
    <Tag
      variant="filled"
      color="warning"
      icon={<ExclamationCircleOutlined />}
      className="m-0! text-xs"
    >
      {pending} 项待同步
    </Tag>
  )
}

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
  const allSelected =
    eligible.length > 0 && selectedIds.length === eligible.length
  const pendingIds = eligible
    .filter((target) => {
      const summary = summaries.get(target.id)
      return (
        summary &&
        (summary.missing > 0 || summary.outdated > 0 || summary.error > 0)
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
            {pendingIds.length > 0 && pendingIds.length < eligible.length && (
              <Button
                type="link"
                size="small"
                className="p-0! h-auto! text-xs"
                disabled={disabled}
                onClick={() => onChange(pendingIds)}
              >
                仅选待同步（{pendingIds.length}）
              </Button>
            )}
            <Button
              type="link"
              size="small"
              className="p-0! h-auto! text-xs"
              disabled={disabled}
              onClick={() =>
                onChange(allSelected ? [] : eligible.map(({ id }) => id))
              }
            >
              {allSelected ? '清空' : `全选（${eligible.length}）`}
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
            const summary = summaries.get(target.id)
            const { skippedKinds } = scopeForTarget(scope, target)
            return (
              <button
                key={target.id}
                type="button"
                disabled={disabled}
                onClick={() => toggleTarget(target.id)}
                className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-solid text-left cursor-pointer transition-colors ${
                  checked
                    ? 'border-[var(--ant-color-primary)] bg-[var(--ant-color-primary-bg)]'
                    : 'border-[var(--ant-color-border-secondary)] bg-[var(--ant-color-bg-container)] hover:border-[var(--ant-color-border)]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    className="pointer-events-none"
                  />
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
                {summary && <TargetBadge summary={summary} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
