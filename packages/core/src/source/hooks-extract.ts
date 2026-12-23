import { resolvePlatformAdapter } from '@agentweave/adapters'
import {
  isPortableHookEvent,
  type PortableHookEvent,
  type StandardHookHandler,
  type StandardHooksConfig,
} from '@agentweave/protocol'
import { alternatives } from './hook-matchers.js'

const CURSOR_TO_PORTABLE: Record<string, PortableHookEvent> = {
  sessionStart: 'SessionStart',
  beforeSubmitPrompt: 'UserPromptSubmit',
  preToolUse: 'PreToolUse',
  postToolUse: 'PostToolUse',
  stop: 'Stop',
}

const ANTIGRAVITY_TO_PORTABLE: Record<string, PortableHookEvent> = {
  SessionStart: 'SessionStart',
  PreInvocation: 'UserPromptSubmit',
  PreToolUse: 'PreToolUse',
  PostToolUse: 'PostToolUse',
  Stop: 'Stop',
}

const ROOT_VARS = ['${CLAUDE_PLUGIN_ROOT}', '${CURSOR_PLUGIN_ROOT}']
const DATA_VARS = ['${CLAUDE_PLUGIN_DATA}']

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizePluginVars(text: string): string {
  let result = text
  for (const variable of ROOT_VARS) {
    result = result.split(variable).join('${PLUGIN_ROOT}')
  }
  for (const variable of DATA_VARS) {
    result = result.split(variable).join('${PLUGIN_DATA}')
  }
  return result
}

function restoreAntigravityRelativePaths(command: string): string {
  // Rewrite `./foo` command tokens back to `${PLUGIN_ROOT}/foo` so Codex/Claude/Cursor resolve them properly.
  return command.replace(
    /(^|[\s"'])\.\/([^\s"']+)/gu,
    (_full, prefix: string, rel: string) => `${prefix}\${PLUGIN_ROOT}/${rel}`,
  )
}

const TOOL_HOOK_EVENTS = new Set<PortableHookEvent>([
  'PreToolUse',
  'PostToolUse',
])

const ALIAS_TOKEN_PATTERN = /^@[a-zA-Z][\w-]*$/

function restoreToolMatcherAliases(
  rawMatcher: string,
  sourcePlatform: string,
): string {
  const aliasMap =
    resolvePlatformAdapter(sourcePlatform)?.build?.pluginSpec?.hookToolAliases
  if (!aliasMap) return rawMatcher

  const aliasEntries = Object.entries(aliasMap)
    .filter(([, pattern]) => Boolean(pattern?.trim()))
    .map(([name, pattern]) => ({
      alias: `@${name}`,
      parts: alternatives(pattern),
    }))
    .sort((a, b) => b.parts.length - a.parts.length)
  if (!aliasEntries.length) return rawMatcher

  const rawParts = alternatives(rawMatcher)
  const restoredParts: string[] = []
  let changed = false
  let index = 0
  while (index < rawParts.length) {
    let matched = false
    for (const entry of aliasEntries) {
      const len = entry.parts.length
      if (index + len > rawParts.length) continue
      let allEqual = true
      for (let offset = 0; offset < len; offset++) {
        if (rawParts[index + offset] !== entry.parts[offset]) {
          allEqual = false
          break
        }
      }
      if (allEqual) {
        restoredParts.push(entry.alias)
        index += len
        changed = true
        matched = true
        break
      }
    }
    if (!matched) {
      restoredParts.push(rawParts[index])
      index += 1
    }
  }
  if (!changed) return rawMatcher

  const candidate = restoredParts.join('|')
  const reexpanded: string[] = []
  for (const part of alternatives(candidate)) {
    const trimmed = part.trim()
    if (!ALIAS_TOKEN_PATTERN.test(trimmed)) {
      reexpanded.push(part)
      continue
    }
    const name = trimmed.slice(1)
    if (!Object.hasOwn(aliasMap, name) || !aliasMap[name]?.trim()) {
      return rawMatcher
    }
    reexpanded.push(aliasMap[name])
  }
  return reexpanded.join('|') === rawMatcher ? candidate : rawMatcher
}

function extractHandlerObject(
  raw: unknown,
  sourcePlatform: string,
  event: PortableHookEvent,
  inheritedMatcher?: string,
): StandardHookHandler | null {
  if (!isRecord(raw)) return null
  if (raw.type !== undefined && raw.type !== 'command') return null
  if (typeof raw.command !== 'string' || !raw.command.trim()) return null

  const rawCommand = raw.command.trim()
  const command =
    sourcePlatform === 'antigravity'
      ? restoreAntigravityRelativePaths(normalizePluginVars(rawCommand))
      : normalizePluginVars(rawCommand)

  const handler: StandardHookHandler = { command }
  if (Array.isArray(raw.args)) {
    if (!raw.args.every((item) => typeof item === 'string')) return null
    if (raw.args.length) {
      handler.args = raw.args.map((item) => normalizePluginVars(item))
    }
  }

  const rawMatcher =
    typeof raw.matcher === 'string' && raw.matcher.trim()
      ? raw.matcher.trim()
      : inheritedMatcher
  if (rawMatcher) {
    // Non-tool lifecycle events do not support portable matchers; keep native hooks verbatim.
    if (!TOOL_HOOK_EVENTS.has(event)) return null
    if (!(sourcePlatform === 'antigravity' && rawMatcher === '.*')) {
      handler.matcher = restoreToolMatcherAliases(rawMatcher, sourcePlatform)
    }
  }

  if (raw.timeout !== undefined) {
    if (
      typeof raw.timeout !== 'number' ||
      !Number.isFinite(raw.timeout) ||
      raw.timeout <= 0
    ) {
      return null
    }
    handler.timeout = raw.timeout
  }

  // Reject handlers with unknown platform-specific keys so we never drop data silently.
  const knownKeys = new Set(['type', 'command', 'args', 'matcher', 'timeout'])
  for (const key of Object.keys(raw)) {
    if (!knownKeys.has(key)) return null
  }

  return handler
}

function parseEventEntries(
  entries: unknown,
  sourcePlatform: string,
  event: PortableHookEvent,
): StandardHookHandler[] | null {
  if (!Array.isArray(entries) || entries.length === 0) return null
  const result: StandardHookHandler[] = []
  for (const item of entries) {
    if (isRecord(item) && Array.isArray(item.hooks)) {
      const groupMatcher =
        typeof item.matcher === 'string' && item.matcher.trim()
          ? item.matcher.trim()
          : undefined
      if (!item.hooks.length) return null
      for (const inner of item.hooks) {
        const parsed = extractHandlerObject(
          inner,
          sourcePlatform,
          event,
          groupMatcher,
        )
        if (!parsed) return null
        result.push(parsed)
      }
      continue
    }
    const parsed = extractHandlerObject(item, sourcePlatform, event)
    if (!parsed) return null
    result.push(parsed)
  }
  return result.length ? result : null
}

/**
 * Collects plugin-relative file paths referenced via `${PLUGIN_ROOT}/...` or `./...`
 * inside portable hook commands and arguments.
 */
export function extractReferencedPluginPaths(
  config: StandardHooksConfig,
): string[] {
  const refs = new Set<string>()
  const scanText = (text: string) => {
    for (const match of text.matchAll(
      /(?:\$\{PLUGIN_ROOT\}\/|(?:^|[\s"'])\.\/)([^\s"'`]+)/gu,
    )) {
      const rel = match[1]?.replace(/\\/gu, '/').replace(/^\/+/u, '')
      if (rel && !rel.includes('..')) refs.add(rel)
    }
  }
  for (const list of Object.values(config.hooks)) {
    for (const handler of list ?? []) {
      scanText(handler.command)
      for (const arg of handler.args ?? []) scanText(arg)
    }
  }
  return [...refs]
}

/**
 * Losslessly extracts a native platform hooks document back into canonical
 * `StandardHooksConfig` ONLY when every event and handler fits the portable
 * contract; otherwise returns `null` so the caller preserves the native file
 * verbatim under `platforms[sourcePlatform]`.
 */
export function extractNativeHooksToStandard(
  doc: Record<string, unknown>,
  sourcePlatform: string,
): StandardHooksConfig | null {
  if (sourcePlatform === 'antigravity' && !isRecord(doc.hooks)) {
    const groups = Object.entries(doc)
    if (!groups.length) return null
    const hooks: Partial<Record<PortableHookEvent, StandardHookHandler[]>> = {}
    for (const [, groupVal] of groups) {
      if (!isRecord(groupVal)) return null
      if (groupVal.enabled === false) return null
      for (const [key, val] of Object.entries(groupVal)) {
        if (key === 'enabled') continue
        const portableEvent = ANTIGRAVITY_TO_PORTABLE[key]
        if (!portableEvent) return null
        const parsed = parseEventEntries(val, 'antigravity', portableEvent)
        if (!parsed) return null
        hooks[portableEvent] = [...(hooks[portableEvent] ?? []), ...parsed]
      }
    }
    return Object.keys(hooks).length ? { hooks } : null
  }

  if (!isRecord(doc.hooks)) return null
  const hooks: Partial<Record<PortableHookEvent, StandardHookHandler[]>> = {}
  for (const [eventName, entries] of Object.entries(doc.hooks)) {
    const portableEvent =
      sourcePlatform === 'cursor'
        ? CURSOR_TO_PORTABLE[eventName]
        : isPortableHookEvent(eventName)
          ? eventName
          : undefined
    if (!portableEvent) return null
    const parsed = parseEventEntries(entries, sourcePlatform, portableEvent)
    if (!parsed) return null
    hooks[portableEvent] = [...(hooks[portableEvent] ?? []), ...parsed]
  }

  if (!Object.keys(hooks).length) return null
  return {
    ...(typeof doc.description === 'string' &&
      doc.description.trim() && { description: doc.description.trim() }),
    hooks,
  }
}
