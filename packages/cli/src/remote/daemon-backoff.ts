export const DEFAULT_NETWORK_RETRY_DELAYS_MS = [
  5 * 60_000,
  25 * 60_000,
  60 * 60_000,
] as const

export const ADAPTIVE_LIGHT_IDLE_AFTER_MS = 10 * 60_000
export const ADAPTIVE_DEEP_IDLE_AFTER_MS = 40 * 60_000
export const ADAPTIVE_LIGHT_INTERVAL_MS = 5 * 60_000
export const ADAPTIVE_DEEP_INTERVAL_MS = 15 * 60_000

const NON_RETRYABLE_AUTH_RE =
  /Authentication failed|Permission denied|Repository not found|could not read Username|invalid username or password|access denied|HTTP\s+40[134]\b|returned error:\s*40[134]\b/iu

const TRANSIENT_NETWORK_RE =
  /超时|timed?\s*out|Could not resolve host|Temporary failure in name resolution|Failed to connect|Unable to access|Connection reset|Connection refused|Connection closed|kex_exchange_identification|Broken pipe|connection abort|Network is unreachable|No route to host|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|TLS|SSL|Empty reply from server|HTTP\s+(?:429|5\d\d)\b|returned error:\s*(?:429|5\d\d)\b|The remote end hung up/iu

export function isTransientNetworkError(message: string): boolean {
  if (!message) return false
  if (NON_RETRYABLE_AUTH_RE.test(message)) return false
  return TRANSIENT_NETWORK_RE.test(message)
}

export type BackoffMode =
  | 'normal'
  | 'network-backoff'
  | 'network-suspended'
  | 'paused-nonretryable'

export type BackoffCheckResult =
  | { skip: false }
  | { skip: true; mode: Exclude<BackoffMode, 'normal'>; nextRetryAt?: number }

export function createDaemonBackoff(
  delaysMs: readonly number[] = DEFAULT_NETWORK_RETRY_DELAYS_MS,
) {
  let mode: BackoffMode = 'normal'
  let networkAttempts = 0
  let nextRetryAt: number | undefined
  let pausedSignature: string | undefined

  function reset() {
    mode = 'normal'
    networkAttempts = 0
    nextRetryAt = undefined
    pausedSignature = undefined
  }

  function check(trigger: string, now: number): BackoffCheckResult {
    if (trigger === 'fs-change' || trigger === 'fs-pending') {
      if (mode !== 'normal') reset()
      return { skip: false }
    }
    if (trigger === 'wake' || trigger === 'unlock') {
      if (mode === 'paused-nonretryable') {
        return { skip: true, mode }
      }
      if (mode !== 'normal') reset()
      return { skip: false }
    }
    if (trigger === 'startup' || trigger === 'once') {
      return { skip: false }
    }
    if (mode === 'paused-nonretryable') {
      return { skip: true, mode }
    }
    if (mode === 'network-suspended') {
      return { skip: true, mode }
    }
    if (
      mode === 'network-backoff' &&
      nextRetryAt !== undefined &&
      now < nextRetryAt
    ) {
      return { skip: true, mode, nextRetryAt }
    }
    return { skip: false }
  }

  function recordNonRetryable(signature: string): { shouldNotify: boolean } {
    const first =
      mode !== 'paused-nonretryable' || pausedSignature !== signature
    mode = 'paused-nonretryable'
    pausedSignature = signature
    nextRetryAt = undefined
    return { shouldNotify: first }
  }

  function recordNetworkError(
    now: number,
  ):
    | { action: 'retry'; delayMs: number; attempt: number; nextRetryAt: number }
    | { action: 'suspend'; shouldNotify: boolean } {
    if (networkAttempts < delaysMs.length) {
      const delayMs = delaysMs[networkAttempts]
      networkAttempts += 1
      mode = 'network-backoff'
      nextRetryAt = now + delayMs
      return { action: 'retry', delayMs, attempt: networkAttempts, nextRetryAt }
    }
    const shouldNotify = mode !== 'network-suspended'
    mode = 'network-suspended'
    nextRetryAt = undefined
    return { action: 'suspend', shouldNotify }
  }

  return {
    get mode() {
      return mode
    },
    get networkAttempts() {
      return networkAttempts
    },
    check,
    reset,
    recordNonRetryable,
    recordNetworkError,
  }
}

export type AdaptivePollOptions = {
  baseIntervalMs: number
  lightIdleAfterMs?: number
  deepIdleAfterMs?: number
  lightIntervalMs?: number
  deepIntervalMs?: number
}

export function createAdaptivePollSchedule(
  options: AdaptivePollOptions,
  initialNow: number,
) {
  const baseMs = Math.max(1_000, options.baseIntervalMs)
  const lightAfterMs = options.lightIdleAfterMs ?? ADAPTIVE_LIGHT_IDLE_AFTER_MS
  const deepAfterMs = options.deepIdleAfterMs ?? ADAPTIVE_DEEP_IDLE_AFTER_MS
  const lightMs = Math.max(
    baseMs,
    options.lightIntervalMs ?? ADAPTIVE_LIGHT_INTERVAL_MS,
  )
  const deepMs = Math.max(
    lightMs,
    options.deepIntervalMs ?? ADAPTIVE_DEEP_INTERVAL_MS,
  )

  let idleSince = initialNow
  let lastIntervalMs = baseMs
  let nextPollAt = initialNow + baseMs

  function intervalForIdle(idleMs: number): number {
    if (idleMs >= deepAfterMs) return deepMs
    if (idleMs >= lightAfterMs) return lightMs
    return baseMs
  }

  function currentIntervalMs(now: number): number {
    return intervalForIdle(Math.max(0, now - idleSince))
  }

  function isDue(now: number): boolean {
    const interval = currentIntervalMs(now)
    // Guard against NTP backward clock jumps stranding nextPollAt far in the future.
    if (nextPollAt - now > interval * 2) {
      nextPollAt = now + interval
    }
    return now >= nextPollAt
  }

  function markActivity(now: number): {
    intervalMs: number
    tierChanged: boolean
  } {
    const tierChanged = lastIntervalMs !== baseMs
    idleSince = now
    lastIntervalMs = baseMs
    nextPollAt = now + baseMs
    return { intervalMs: baseMs, tierChanged }
  }

  function markIdleTick(now: number): {
    intervalMs: number
    previousMs: number
    tierChanged: boolean
  } {
    const previousMs = lastIntervalMs
    const intervalMs = currentIntervalMs(now)
    lastIntervalMs = intervalMs
    nextPollAt = now + intervalMs
    return {
      intervalMs,
      previousMs,
      tierChanged: intervalMs !== previousMs,
    }
  }

  return {
    get nextPollAt() {
      return nextPollAt
    },
    get currentMs() {
      return lastIntervalMs
    },
    currentIntervalMs,
    isDue,
    markActivity,
    markIdleTick,
  }
}
