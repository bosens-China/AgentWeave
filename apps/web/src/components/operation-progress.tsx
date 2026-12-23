import type { OperationProgressStatus } from '@agentweave/protocol'
import {
  CheckCircleFilled,
  CloseCircleFilled,
  LoadingOutlined,
  MinusCircleOutlined,
} from '@ant-design/icons'
import {
  formatBytes,
  formatDuration,
  type ProgressStepItem,
} from '../lib/progress'

function StatusIcon({ status }: { status: OperationProgressStatus }) {
  if (status === 'start' || status === 'update') {
    return (
      <LoadingOutlined
        spin
        className="text-xs text-blue-600 dark:text-blue-400 shrink-0"
      />
    )
  }
  if (status === 'success') {
    return (
      <CheckCircleFilled className="text-xs text-emerald-600 dark:text-emerald-400 shrink-0" />
    )
  }
  if (status === 'error') {
    return (
      <CloseCircleFilled className="text-xs text-red-600 dark:text-red-400 shrink-0" />
    )
  }
  return (
    <MinusCircleOutlined className="text-xs text-[var(--aw-text-muted)] shrink-0" />
  )
}

export function OperationProgressList({
  steps,
  title = '执行进度',
}: {
  steps: ProgressStepItem[]
  title?: string
}) {
  if (!steps.length) return null
  return (
    <div className="rounded-lg border border-solid border-[var(--aw-border)] bg-[var(--aw-subtle)]/75 px-3.5 py-2.5 flex flex-col gap-2">
      <div className="text-xs font-medium text-[var(--aw-text-secondary)]">
        {title}
      </div>
      <div className="flex flex-col gap-1.5 max-h-44 overflow-y-auto pr-0.5">
        {steps.map((step) => {
          const duration = formatDuration(step.durationMs)
          const bytes =
            step.bytesLoaded !== undefined
              ? step.bytesTotal && step.bytesTotal > 0
                ? `${formatBytes(step.bytesLoaded)} / ${formatBytes(step.bytesTotal)}`
                : formatBytes(step.bytesLoaded)
              : null
          const showTarget =
            step.targetName && !step.message.includes(step.targetName)
          return (
            <div
              key={step.key}
              className="flex items-start justify-between gap-2 text-xs leading-relaxed"
            >
              <div className="flex items-start gap-2 min-w-0">
                <span className="mt-0.5 flex items-center">
                  <StatusIcon status={step.status} />
                </span>
                <span className="text-[var(--aw-text)] wrap-anywhere">
                  {step.current !== undefined && step.total !== undefined && (
                    <span className="font-mono text-[var(--aw-text-muted)] mr-1">
                      [{step.current}/{step.total}]
                    </span>
                  )}
                  {showTarget && (
                    <span className="font-medium mr-1">
                      {step.targetName} ·
                    </span>
                  )}
                  {step.message}
                </span>
              </div>
              {(bytes || duration) && (
                <span className="shrink-0 font-mono text-[11px] text-[var(--aw-text-muted)] tabular-nums">
                  {[bytes, duration].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
