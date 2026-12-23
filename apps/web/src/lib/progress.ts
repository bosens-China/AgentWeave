import type {
  OperationProgressEvent,
  OperationProgressPhase,
  OperationProgressStatus,
} from '@agentweave/protocol'

export type ProgressStepItem = {
  key: string
  phase: OperationProgressPhase
  status: OperationProgressStatus
  message: string
  targetId?: string
  targetName?: string
  current?: number
  total?: number
  durationMs?: number
  bytesLoaded?: number
  bytesTotal?: number
}

export function formatDuration(durationMs?: number): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return null
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))}ms`
  return `${(durationMs / 1000).toFixed(1)}s`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function appendProgressStep(
  steps: ProgressStepItem[],
  event: OperationProgressEvent,
): ProgressStepItem[] {
  const matchIndex = [...steps]
    .reverse()
    .findIndex(
      (item) =>
        (item.status === 'start' || item.status === 'update') &&
        item.phase === event.phase &&
        item.targetId === event.targetId &&
        item.current === event.current,
    )
  if (matchIndex !== -1) {
    const index = steps.length - 1 - matchIndex
    const next = [...steps]
    next[index] = {
      ...next[index],
      ...event,
    }
    return next
  }
  return [
    ...steps,
    {
      ...event,
      key: `${steps.length}:${event.phase}:${event.targetId ?? ''}:${event.current ?? ''}`,
    },
  ]
}
