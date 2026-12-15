export const PORTABLE_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
] as const

export type PortableHookEvent = (typeof PORTABLE_HOOK_EVENTS)[number]

export type StandardHookHandler = {
  /** Executable or script path (supports `${PLUGIN_ROOT}` and `./relative` paths). */
  command: string
  /** Optional CLI arguments passed to `command`. */
  args?: string[]
  /** Tool-name regex or | separated alternatives such as @shell|@file for `PreToolUse` / `PostToolUse`. */
  matcher?: string
  /** Optional timeout in seconds. */
  timeout?: number
  /** Optional platform-specific extension fields keyed by targetId. */
  options?: Record<string, Record<string, unknown>>
}

export type StandardHooksConfig = {
  description?: string
  hooks: Partial<Record<PortableHookEvent, StandardHookHandler[]>>
}

export function isPortableHookEvent(value: string): value is PortableHookEvent {
  return (PORTABLE_HOOK_EVENTS as readonly string[]).includes(value)
}
