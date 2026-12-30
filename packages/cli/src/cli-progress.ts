import type {
  OperationProgressEvent,
  OperationProgressReporter,
} from '@agentweave/protocol'

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const SPINNER_INTERVAL_MS = 80

export function formatDuration(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return ''
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))}ms`
  return `${(durationMs / 1000).toFixed(1)}s`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatProgressText(event: OperationProgressEvent): string {
  const parts: string[] = []
  if (event.current !== undefined && event.total !== undefined) {
    parts.push(`[${event.current}/${event.total}]`)
  }
  if (event.targetName && !event.message.includes(event.targetName)) {
    parts.push(`${event.targetName} ·`)
  }
  parts.push(event.message)
  if (event.bytesLoaded !== undefined) {
    const bytes =
      event.bytesTotal !== undefined && event.bytesTotal > 0
        ? `${formatBytes(event.bytesLoaded)} / ${formatBytes(event.bytesTotal)}`
        : formatBytes(event.bytesLoaded)
    parts.push(`(${bytes})`)
  }
  return parts.join(' ')
}

function statusSymbol(status: OperationProgressEvent['status']): string {
  if (status === 'success') return '✓'
  if (status === 'error') return '✗'
  if (status === 'skip') return '–'
  return '•'
}

export type CliProgressOptions = {
  json?: boolean
  isTTY?: boolean
  writeStderr?: (chunk: string) => void
  intervalMs?: number
}

export type CliProgressRenderer = {
  reporter: OperationProgressReporter | undefined
  stop: () => void
}

export function createCliProgressRenderer(
  options: CliProgressOptions = {},
): CliProgressRenderer {
  if (options.json) {
    return { reporter: undefined, stop: () => {} }
  }

  const isDumb = process.env.TERM === 'dumb'
  const isTTY = !isDumb && (options.isTTY ?? Boolean(process.stderr.isTTY))
  const writeStderr =
    options.writeStderr ?? ((chunk: string) => void process.stderr.write(chunk))
  const intervalMs = options.intervalMs ?? SPINNER_INTERVAL_MS

  if (!isTTY) {
    const reporter: OperationProgressReporter = (event) => {
      if (event.phase === 'done' && event.status === 'success') return
      const text = formatProgressText(event)
      if (event.status === 'start' || event.status === 'update') {
        writeStderr(`• ${text}\n`)
        return
      }
      const duration = formatDuration(event.durationMs)
      const suffix = duration ? ` (${duration})` : ''
      writeStderr(`${statusSymbol(event.status)} ${text}${suffix}\n`)
    }
    return { reporter, stop: () => {} }
  }

  let timer: ReturnType<typeof setInterval> | null = null
  let frameIndex = 0
  let activeLine: string | null = null
  let activeStartedAt = 0

  function renderActive() {
    if (!activeLine) return
    const frame = SPINNER_FRAMES[frameIndex % SPINNER_FRAMES.length]
    const elapsed = formatDuration(Date.now() - activeStartedAt)
    writeStderr(
      `\r\x1b[2K${frame} ${activeLine}${elapsed ? ` (${elapsed})` : ''}`,
    )
  }

  function clearActive() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (activeLine !== null) {
      writeStderr('\r\x1b[2K')
      activeLine = null
    }
  }

  const reporter: OperationProgressReporter = (event) => {
    const text = formatProgressText(event)
    if (event.status === 'start' || event.status === 'update') {
      if (event.status === 'start' || activeLine === null) {
        activeStartedAt = Date.now()
      }
      activeLine = text
      renderActive()
      if (!timer) {
        timer = setInterval(() => {
          frameIndex += 1
          renderActive()
        }, intervalMs)
        timer.unref?.()
      }
      return
    }
    clearActive()
    if (event.phase === 'done' && event.status === 'success') return
    const duration = formatDuration(event.durationMs)
    const suffix = duration ? ` (${duration})` : ''
    writeStderr(`${statusSymbol(event.status)} ${text}${suffix}\n`)
  }

  return {
    reporter,
    stop: clearActive,
  }
}
