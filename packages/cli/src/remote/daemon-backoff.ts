export const DEFAULT_NETWORK_RETRY_DELAYS_MS = [
  5 * 60_000,
  25 * 60_000,
  60 * 60_000,
] as const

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
    if (
      trigger === 'wake' ||
      trigger === 'fs-change' ||
      trigger === 'fs-pending'
    ) {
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
