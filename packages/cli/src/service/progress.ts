import type {
  OperationProgressEvent,
  OperationProgressPhase,
  OperationProgressReporter,
} from '@agentweave/protocol'

export type ServiceRunOptions = {
  onProgress?: OperationProgressReporter
}

export function reportProgress(
  onProgress: OperationProgressReporter | undefined,
  event: OperationProgressEvent,
) {
  if (!onProgress) return
  try {
    onProgress(event)
  } catch {
    // Never let a progress listener abort the actual operation.
  }
}

export async function runProgressStep<T>(
  onProgress: OperationProgressReporter | undefined,
  meta: {
    phase: OperationProgressPhase
    message: string
    successMessage?: string | ((value: T) => string)
    targetId?: string
    targetName?: string
    current?: number
    total?: number
  },
  task: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now()
  reportProgress(onProgress, {
    phase: meta.phase,
    status: 'start',
    message: meta.message,
    ...(meta.targetId && { targetId: meta.targetId }),
    ...(meta.targetName && { targetName: meta.targetName }),
    ...(meta.current !== undefined && { current: meta.current }),
    ...(meta.total !== undefined && { total: meta.total }),
  })
  try {
    const value = await task()
    reportProgress(onProgress, {
      phase: meta.phase,
      status: 'success',
      message:
        typeof meta.successMessage === 'function'
          ? meta.successMessage(value)
          : (meta.successMessage ?? meta.message),
      durationMs: Date.now() - startedAt,
      ...(meta.targetId && { targetId: meta.targetId }),
      ...(meta.targetName && { targetName: meta.targetName }),
      ...(meta.current !== undefined && { current: meta.current }),
      ...(meta.total !== undefined && { total: meta.total }),
    })
    return value
  } catch (error) {
    reportProgress(onProgress, {
      phase: meta.phase,
      status: 'error',
      message: meta.message,
      durationMs: Date.now() - startedAt,
      ...(meta.targetId && { targetId: meta.targetId }),
      ...(meta.targetName && { targetName: meta.targetName }),
      ...(meta.current !== undefined && { current: meta.current }),
      ...(meta.total !== undefined && { total: meta.total }),
    })
    throw error
  }
}
