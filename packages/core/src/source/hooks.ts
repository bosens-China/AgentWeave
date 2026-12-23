import {
  PORTABLE_HOOK_EVENTS,
  isPortableHookEvent,
  type PortableHookEvent,
  type StandardHookHandler,
  type StandardHooksConfig,
} from '@agentweave/protocol'
import { resolveToolHandler } from './hook-matchers.js'
import type { TargetCompileSpec } from '../types.js'

const ROOT_VARS = [
  '${CLAUDE_PLUGIN_ROOT}',
  '${CURSOR_PLUGIN_ROOT}',
  '${PLUGIN_ROOT}',
]

const DATA_VARS = ['${CLAUDE_PLUGIN_DATA}', '${PLUGIN_DATA}']

const CURSOR_EVENT_MAP: Record<PortableHookEvent, string> = {
  SessionStart: 'sessionStart',
  UserPromptSubmit: 'beforeSubmitPrompt',
  PreToolUse: 'preToolUse',
  PostToolUse: 'postToolUse',
  Stop: 'stop',
}

const ANTIGRAVITY_EVENT_MAP: Record<PortableHookEvent, string> = {
  SessionStart: 'SessionStart',
  UserPromptSubmit: 'PreInvocation',
  PreToolUse: 'PreToolUse',
  PostToolUse: 'PostToolUse',
  Stop: 'Stop',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizePluginVars(text: string): string {
  let result = text
  for (const variable of ROOT_VARS) {
    if (variable !== '${PLUGIN_ROOT}') {
      result = result.split(variable).join('${PLUGIN_ROOT}')
    }
  }
  for (const variable of DATA_VARS) {
    if (variable !== '${PLUGIN_DATA}') {
      result = result.split(variable).join('${PLUGIN_DATA}')
    }
  }
  return result
}

function replacePluginVars(
  text: string,
  targetRootVar: string,
  targetDataVar?: string,
): string {
  const normalized = normalizePluginVars(text)
  let result =
    targetRootVar === '.'
      ? normalized
          .replaceAll('${PLUGIN_ROOT}/', './')
          .replaceAll('${PLUGIN_ROOT}', '.')
      : normalized.replaceAll('${PLUGIN_ROOT}', targetRootVar)
  if (targetDataVar) {
    result = result.replaceAll('${PLUGIN_DATA}', targetDataVar)
  }
  return result
}

function quoteShellArg(arg: string): string {
  if (/^[A-Za-z0-9._/@:=+${}-]+$/.test(arg)) return arg
  return JSON.stringify(arg)
}

function buildCommandString(
  handler: StandardHookHandler,
  targetRootVar: string,
  targetDataVar?: string,
): string {
  const cmd = replacePluginVars(handler.command, targetRootVar, targetDataVar)
  if (!handler.args?.length) return cmd
  const formattedArgs = handler.args.map((arg) =>
    quoteShellArg(replacePluginVars(arg, targetRootVar, targetDataVar)),
  )
  return `${cmd} ${formattedArgs.join(' ')}`
}

function parseSingleHandler(
  raw: unknown,
  inheritedMatcher?: string,
): StandardHookHandler | null {
  if (!isRecord(raw)) return null
  if (typeof raw.type === 'string' && raw.type !== 'command') return null
  if (typeof raw.command !== 'string' || !raw.command.trim()) return null

  const handler: StandardHookHandler = {
    command: normalizePluginVars(raw.command.trim()),
  }

  if (
    Array.isArray(raw.args) &&
    raw.args.every((item) => typeof item === 'string')
  ) {
    if (raw.args.length) {
      handler.args = raw.args.map((item) => normalizePluginVars(item))
    }
  }

  const matcher =
    typeof raw.matcher === 'string' && raw.matcher.trim()
      ? raw.matcher.trim()
      : inheritedMatcher
  if (matcher) handler.matcher = matcher

  if (
    typeof raw.timeout === 'number' &&
    Number.isFinite(raw.timeout) &&
    raw.timeout > 0
  ) {
    handler.timeout = raw.timeout
  }

  if (isRecord(raw.options)) {
    const cleanOptions: Record<string, Record<string, unknown>> = {}
    for (const [k, v] of Object.entries(raw.options)) {
      if (isRecord(v) && Object.keys(v).length) cleanOptions[k] = v
    }
    if (Object.keys(cleanOptions).length) handler.options = cleanOptions
  }

  return handler
}

export function parseStandardHooks(
  raw: unknown,
  warnings?: string[],
): StandardHooksConfig | undefined {
  if (!isRecord(raw)) {
    warnings?.push('hooks.json 必须是有效的 JSON 对象，已忽略')
    return undefined
  }
  const rawHooks = isRecord(raw.hooks) ? raw.hooks : null
  if (!rawHooks) {
    warnings?.push('hooks.json 缺少 hooks 对象字段，已忽略')
    return undefined
  }

  const hooks: Partial<Record<PortableHookEvent, StandardHookHandler[]>> = {}
  for (const [eventName, entries] of Object.entries(rawHooks)) {
    if (!isPortableHookEvent(eventName)) {
      warnings?.push(
        `hooks.json 含非标准生命周期事件「${eventName}」（标准支持：${PORTABLE_HOOK_EVENTS.join('、')}），已跳过；平台独有事件请放入 .<target>/ 目录`,
      )
      continue
    }
    if (!Array.isArray(entries)) {
      warnings?.push(`hooks.json 中事件「${eventName}」的值必须是数组，已跳过`)
      continue
    }
    const parsedList: StandardHookHandler[] = []
    for (const item of entries) {
      // Support both flat handler `{ command, args?, matcher?, timeout? }`
      // and Claude/Codex nested matcher wrapper `{ matcher?, hooks: [{ type: 'command', command }] }`.
      if (isRecord(item) && Array.isArray(item.hooks)) {
        const groupMatcher =
          typeof item.matcher === 'string' && item.matcher.trim()
            ? item.matcher.trim()
            : undefined
        for (const inner of item.hooks) {
          const parsed = parseSingleHandler(inner, groupMatcher)
          if (parsed) parsedList.push(parsed)
          else {
            warnings?.push(
              `hooks.json 中事件「${eventName}」包含无法识别的处理器项，已跳过`,
            )
          }
        }
        continue
      }
      const parsed = parseSingleHandler(item)
      if (parsed) parsedList.push(parsed)
      else {
        warnings?.push(
          `hooks.json 中事件「${eventName}」包含无法识别的处理器项，已跳过`,
        )
      }
    }
    if (parsedList.length) {
      hooks[eventName] = parsedList
    }
  }

  if (!Object.keys(hooks).length) return undefined
  return {
    ...(typeof raw.description === 'string' &&
      raw.description.trim() && { description: raw.description.trim() }),
    hooks,
  }
}

export function compileHooksForTarget(
  config: StandardHooksConfig,
  target: TargetCompileSpec,
  pluginName: string,
  warnings: string[],
): { path: string; content: string } | null {
  const events = Object.entries(config.hooks).filter(
    ([, list]) => Array.isArray(list) && list.length > 0,
  ) as Array<[PortableHookEvent, StandardHookHandler[]]>
  if (!events.length) return null

  const format = target.hooksFormat ?? 'none'
  if (format === 'none') {
    warnings.push(
      `${pluginName} → ${target.name}：该平台不支持标准 hooks.json，已跳过运行期生命周期钩子`,
    )
    return null
  }

  for (const entry of events) {
    if (entry[0] === 'PreToolUse' || entry[0] === 'PostToolUse') {
      entry[1] = entry[1].map((handler) =>
        resolveToolHandler(handler, target, pluginName, warnings),
      )
    }
  }

  if (format === 'claude' || format === 'codex') {
    const rootVar =
      target.rootVariable ??
      (format === 'claude' ? '${CLAUDE_PLUGIN_ROOT}' : '${PLUGIN_ROOT}')
    const outHooks: Record<string, unknown[]> = {}
    for (const [event, handlers] of events) {
      const grouped = new Map<string, Record<string, unknown>[]>()
      for (const handler of handlers) {
        const matcherKey =
          event === 'PreToolUse' || event === 'PostToolUse'
            ? (handler.matcher ?? '')
            : ''
        const bucket = grouped.get(matcherKey) ?? []
        const extras = handler.options?.[target.id] ?? {}
        bucket.push({
          type: 'command',
          command: buildCommandString(handler, rootVar, target.dataVariable),
          ...(handler.timeout !== undefined && { timeout: handler.timeout }),
          ...extras,
        })
        grouped.set(matcherKey, bucket)
      }
      outHooks[event] = [...grouped.entries()].map(([matcher, items]) => ({
        ...(matcher && { matcher }),
        hooks: items,
      }))
    }
    const doc: Record<string, unknown> = {
      ...(config.description && { description: config.description }),
      hooks: outHooks,
    }
    return {
      path: target.hooksPath ?? 'hooks/hooks.json',
      content: `${JSON.stringify(doc, null, 2)}\n`,
    }
  }

  if (format === 'cursor') {
    const rootVar = target.rootVariable ?? '${CURSOR_PLUGIN_ROOT}'
    const outHooks: Record<string, unknown[]> = {}
    for (const [event, handlers] of events) {
      const cursorEvent = CURSOR_EVENT_MAP[event]
      outHooks[cursorEvent] = handlers.map((handler) => {
        const extras = handler.options?.[target.id] ?? {}
        return {
          command: buildCommandString(handler, rootVar, target.dataVariable),
          ...((event === 'PreToolUse' || event === 'PostToolUse') &&
            handler.matcher && { matcher: handler.matcher }),
          ...(handler.timeout !== undefined && { timeout: handler.timeout }),
          ...extras,
        }
      })
    }
    return {
      path: target.hooksPath ?? 'hooks/hooks.json',
      content: `${JSON.stringify({ hooks: outHooks }, null, 2)}\n`,
    }
  }

  if (format === 'antigravity') {
    const group: Record<string, unknown> = { enabled: true }
    for (const [event, handlers] of events) {
      const agyEvent = ANTIGRAVITY_EVENT_MAP[event]
      const isToolEvent = event === 'PreToolUse' || event === 'PostToolUse'
      if (isToolEvent) {
        const grouped = new Map<string, Record<string, unknown>[]>()
        for (const handler of handlers) {
          const matcherKey = handler.matcher ?? '.*'
          const bucket = grouped.get(matcherKey) ?? []
          const extras = handler.options?.[target.id] ?? {}
          bucket.push({
            type: 'command',
            command: buildCommandString(handler, '.', target.dataVariable),
            ...(handler.timeout !== undefined && { timeout: handler.timeout }),
            ...extras,
          })
          grouped.set(matcherKey, bucket)
        }
        group[agyEvent] = [...grouped.entries()].map(([matcher, items]) => ({
          matcher,
          hooks: items,
        }))
      } else {
        group[agyEvent] = handlers.map((handler) => {
          const extras = handler.options?.[target.id] ?? {}
          return {
            type: 'command',
            command: buildCommandString(handler, '.', target.dataVariable),
            ...(handler.timeout !== undefined && { timeout: handler.timeout }),
            ...extras,
          }
        })
      }
    }
    return {
      path: target.hooksPath ?? 'hooks.json',
      content: `${JSON.stringify({ [pluginName]: group }, null, 2)}\n`,
    }
  }

  // Agent Plugins 1.1.0 portable format
  const rootVar = target.rootVariable ?? '${PLUGIN_ROOT}'
  const outHooks: Record<string, unknown[]> = {}
  for (const [event, handlers] of events) {
    outHooks[event] = handlers.map((handler) => ({
      command: replacePluginVars(handler.command, rootVar, target.dataVariable),
      ...(handler.args?.length && {
        args: handler.args.map((arg) =>
          replacePluginVars(arg, rootVar, target.dataVariable),
        ),
      }),
    }))
  }
  const doc = {
    $schema: 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json',
    hooks: outHooks,
  }
  return {
    path: target.hooksPath ?? 'hooks.json',
    content: `${JSON.stringify(doc, null, 2)}\n`,
  }
}
