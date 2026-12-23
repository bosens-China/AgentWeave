import type {
  OperationProgressEvent,
  OperationProgressReporter,
} from '@agentweave/protocol'
import { stderr as defaultStderr } from 'node:process'

export type TerminalProgressStream = {
  isTTY?: boolean
  write: (chunk: string) => unknown
}

export type CreateTerminalProgressOptions = {
  stream?: TerminalProgressStream
  tty?: boolean
  json?: boolean
  intervalMs?: number
}

export type TerminalProgressController = {
  report: OperationProgressReporter
  stop: () => void
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const DEFAULT_INTERVAL_MS = 80
const BYTES_PER_MB = 1024 * 1024
const NON_TTY_BYTE_STEP = 2 * BYTES_PER_MB

function formatDuration(durationMs?: number): string {
  if (
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  ) {
    return ''
  }
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`
  return `${(durationMs / 1000).toFixed(1)}s`
}

function formatMbValue(bytes: number): string {
  const mb = Math.max(0, bytes) / BYTES_PER_MB
  return mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)
}

function formatTransfer(bytesLoaded?: number, bytesTotal?: number): string {
  if (
    typeof bytesLoaded !== 'number' ||
    !Number.isFinite(bytesLoaded) ||
    bytesLoaded < 0
  ) {
    return ''
  }
  const loaded = formatMbValue(bytesLoaded)
  if (
    typeof bytesTotal === 'number' &&
    Number.isFinite(bytesTotal) &&
    bytesTotal > 0
  ) {
    const total = formatMbValue(bytesTotal)
    const pct = Math.min(100, Math.round((bytesLoaded / bytesTotal) * 100))
    return `${loaded} / ${total} MB (${pct}%)`
  }
  return `${loaded} MB`
}

function formatCounter(current?: number, total?: number): string {
  if (
    typeof current === 'number' &&
    typeof total === 'number' &&
    Number.isFinite(current) &&
    Number.isFinite(total) &&
    total > 0
  ) {
    return `[${current}/${total}] `
  }
  return ''
}

function formatBody(event: OperationProgressEvent): string {
  const counter = formatCounter(event.current, event.total)
  const meta: string[] = []
  const transfer = formatTransfer(event.bytesLoaded, event.bytesTotal)
  if (transfer) meta.push(transfer)
  const duration = formatDuration(event.durationMs)
  if (duration) meta.push(duration)
  const suffix = meta.length ? ` (${meta.join(' · ')})` : ''
  return `${counter}${event.message}${suffix}`
}

function terminalSymbol(status: OperationProgressEvent['status']): string {
  if (status === 'success') return '✓'
  if (status === 'error') return '✗'
  if (status === 'skip') return '⊘'
  return '·'
}

export function createTerminalProgressReporter(
  options: CreateTerminalProgressOptions = {},
): TerminalProgressController {
  if (options.json) {
    return {
      report: () => {},
      stop: () => {},
    }
  }

  const stream = options.stream ?? defaultStderr
  const isTty = options.tty ?? Boolean(stream.isTTY)
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS

  if (!isTty) {
    let lastLine = ''
    let lastBytesReported = 0
    let lastPctMilestone = 0

    const writeLine = (line: string) => {
      const sanitized = line.replace(/\r/g, '')
      stream.write(`${sanitized}\n`)
    }

    const report: OperationProgressReporter = (event) => {
      if (event.status === 'start') {
        lastBytesReported = 0
        lastPctMilestone = 0
        const line = `· ${formatBody(event)}`
        lastLine = line
        writeLine(line)
        return
      }

      if (event.status === 'update') {
        if (typeof event.bytesLoaded === 'number') {
          if (typeof event.bytesTotal === 'number' && event.bytesTotal > 0) {
            const pct = Math.min(
              100,
              Math.floor((event.bytesLoaded / event.bytesTotal) * 100),
            )
            const milestone = Math.floor(pct / 25) * 25
            if (milestone < 25 || milestone <= lastPctMilestone) return
            lastPctMilestone = milestone
          } else {
            if (event.bytesLoaded - lastBytesReported < NON_TTY_BYTE_STEP) {
              return
            }
            lastBytesReported = event.bytesLoaded
          }
          const line = `· ${formatBody(event)}`
          lastLine = line
          writeLine(line)
          return
        }
        const line = `· ${formatBody(event)}`
        if (line === lastLine) return
        lastLine = line
        writeLine(line)
        return
      }

      lastBytesReported = 0
      lastPctMilestone = 0
      const line = `${terminalSymbol(event.status)} ${formatBody(event)}`
      lastLine = line
      writeLine(line)
    }

    return {
      report,
      stop: () => {},
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null
  let frameIndex = 0
  let activeText = ''
  let hasActiveLine = false

  const clearTimer = () => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  const renderSpinner = () => {
    const frame = SPINNER_FRAMES[frameIndex % SPINNER_FRAMES.length]
    stream.write(`\r\x1b[2K${frame} ${activeText}`)
    hasActiveLine = true
  }

  const ensureSpinner = () => {
    if (timer !== null) return
    timer = setInterval(() => {
      frameIndex = (frameIndex + 1) % SPINNER_FRAMES.length
      renderSpinner()
    }, intervalMs)
    timer.unref?.()
  }

  const stop = () => {
    clearTimer()
    if (hasActiveLine) {
      stream.write('\r\x1b[2K')
      hasActiveLine = false
    }
    activeText = ''
  }

  const report: OperationProgressReporter = (event) => {
    if (event.status === 'start' || event.status === 'update') {
      activeText = formatBody(event)
      if (event.status === 'start') frameIndex = 0
      renderSpinner()
      ensureSpinner()
      return
    }

    clearTimer()
    const prefix = hasActiveLine ? '\r\x1b[2K' : ''
    hasActiveLine = false
    activeText = ''
    stream.write(
      `${prefix}${terminalSymbol(event.status)} ${formatBody(event)}\n`,
    )
  }

  return { report, stop }
}
