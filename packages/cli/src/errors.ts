export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined
}

export function errorHint(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'hint' in error) {
    const hint = (error as { hint?: unknown }).hint
    if (typeof hint === 'string' && hint.trim()) return hint.trim()
  }
  return undefined
}
