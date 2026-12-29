import type {
  GlobalHookCommand,
  GlobalHookSnapshot,
} from '@agentweave/protocol'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { utf8Text } from '../central/validation.js'
import { errorCode, errorMessage } from '../errors.js'
import { actualPath, object } from './files.js'
import type { NativeTarget } from './types.js'

type HookFormatStyle = 'antigravity' | 'cursor' | 'codex-toml' | 'claude-codex'

type HookSpec = {
  path: string
  format: 'json' | 'toml'
  style: HookFormatStyle
  optional: boolean
}

const META_KEYS = new Set(['$schema', 'version', 'description', 'enabled'])
const ANTIGRAVITY_EVENT_KEYS = new Set([
  'SessionStart',
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop',
])

function hookSpecsForTarget(target: NativeTarget): HookSpec[] {
  switch (target.id) {
    case 'antigravity':
      return [
        {
          path: join(target.root, 'hooks.json'),
          format: 'json',
          style: 'antigravity',
          optional: false,
        },
      ]
    case 'cursor':
      return [
        {
          path: join(target.root, 'hooks.json'),
          format: 'json',
          style: 'cursor',
          optional: false,
        },
      ]
    case 'codex':
      return [
        {
          path: join(target.root, 'config.toml'),
          format: 'toml',
          style: 'codex-toml',
          optional: false,
        },
        {
          path: join(target.root, 'hooks.json'),
          format: 'json',
          style: 'claude-codex',
          optional: true,
        },
      ]
    case 'claude':
      return [
        {
          path: join(target.root, 'settings.json'),
          format: 'json',
          style: 'claude-codex',
          optional: false,
        },
      ]
    default:
      return []
  }
}

function parseSingleCommand(
  raw: unknown,
  event: string,
  inherited: {
    matcher?: string
    timeout?: number
    group?: string
    disabled?: boolean
  },
): GlobalHookCommand | null {
  if (!object(raw)) return null
  const matcher =
    typeof raw.matcher === 'string' && raw.matcher.trim()
      ? raw.matcher.trim()
      : inherited.matcher
  const timeout =
    typeof raw.timeout === 'number' &&
    Number.isFinite(raw.timeout) &&
    raw.timeout > 0
      ? raw.timeout
      : inherited.timeout

  let command: string | undefined
  let args: string[] | undefined

  if (typeof raw.command === 'string' && raw.command.trim()) {
    command = raw.command.trim()
    if (
      Array.isArray(raw.args) &&
      raw.args.length > 0 &&
      raw.args.every((item): item is string => typeof item === 'string')
    ) {
      args = [...raw.args]
    }
  } else if (
    Array.isArray(raw.command) &&
    raw.command.length > 0 &&
    raw.command.every((item): item is string => typeof item === 'string') &&
    raw.command[0].trim()
  ) {
    command = raw.command[0].trim()
    if (raw.command.length > 1) args = raw.command.slice(1)
  } else if (
    typeof raw.type === 'string' &&
    raw.type.trim() &&
    raw.type.trim() !== 'command'
  ) {
    command = `[${raw.type.trim()}]`
  }

  if (!command) return null

  return {
    event,
    command,
    ...(args?.length && { args }),
    ...(matcher && { matcher }),
    ...(timeout !== undefined && { timeout }),
    ...(inherited.group && { group: inherited.group }),
    ...(inherited.disabled && { disabled: true }),
  }
}

function collectEventCommands(
  event: string,
  rawEntries: unknown,
  context: { group?: string; disabled?: boolean } = {},
): GlobalHookCommand[] {
  const list = Array.isArray(rawEntries)
    ? rawEntries
    : object(rawEntries)
      ? [rawEntries]
      : []
  const commands: GlobalHookCommand[] = []
  for (const item of list) {
    if (object(item) && Array.isArray(item.hooks)) {
      const matcher =
        typeof item.matcher === 'string' && item.matcher.trim()
          ? item.matcher.trim()
          : undefined
      const timeout =
        typeof item.timeout === 'number' &&
        Number.isFinite(item.timeout) &&
        item.timeout > 0
          ? item.timeout
          : undefined
      for (const inner of item.hooks) {
        const parsed = parseSingleCommand(inner, event, {
          ...context,
          matcher,
          timeout,
        })
        if (parsed) commands.push(parsed)
      }
      continue
    }
    const parsed = parseSingleCommand(item, event, context)
    if (parsed) commands.push(parsed)
  }
  return commands
}

function extractCommandsFromEventMap(
  hooksMap: Record<string, unknown>,
  context: { group?: string; disabled?: boolean } = {},
): GlobalHookCommand[] {
  const commands: GlobalHookCommand[] = []
  for (const [event, rawEntries] of Object.entries(hooksMap)) {
    if (META_KEYS.has(event)) continue
    commands.push(...collectEventCommands(event, rawEntries, context))
  }
  return commands
}

function parseHookDocument(
  rawText: string,
  format: 'json' | 'toml',
  style: HookFormatStyle,
): { commands: GlobalHookCommand[]; error?: string } {
  let doc: unknown
  if (format === 'toml') {
    try {
      doc = parseToml(rawText)
    } catch (error) {
      return { commands: [], error: `TOML 解析失败：${errorMessage(error)}` }
    }
    if (!object(doc)) {
      return { commands: [], error: 'TOML 根节点必须是表对象' }
    }
    if (doc.hooks === undefined) return { commands: [] }
    if (!object(doc.hooks)) {
      return { commands: [], error: '[hooks] 配置区必须是表对象' }
    }
    return { commands: extractCommandsFromEventMap(doc.hooks) }
  }

  const errors: ParseError[] = []
  doc = parseJsonc(rawText, errors, { allowTrailingComma: true })
  if (errors.length > 0 || !object(doc)) {
    return { commands: [], error: 'JSON 格式无效或根节点不是对象' }
  }

  if (style === 'antigravity') {
    const topLevelEvents = Object.keys(doc).filter((key) =>
      ANTIGRAVITY_EVENT_KEYS.has(key),
    )
    if (topLevelEvents.length > 0) {
      return {
        commands: [],
        error: `事件键（${topLevelEvents.join('、')}）直接位于顶层，缺少外层分组名包裹；请改为 { "<groupName>": { "${topLevelEvents[0]}": [...] } } 结构`,
      }
    }
    const topHooks = doc.hooks
    const isFlatHooksLayout =
      object(topHooks) &&
      (Object.values(topHooks).some((val) => Array.isArray(val)) ||
        (Object.keys(topHooks).length === 0 &&
          Object.keys(doc).every(
            (key) => key === 'hooks' || META_KEYS.has(key),
          )))
    if (isFlatHooksLayout) {
      return { commands: extractCommandsFromEventMap(topHooks) }
    }
    const commands: GlobalHookCommand[] = []
    for (const [groupName, groupValue] of Object.entries(doc)) {
      if (META_KEYS.has(groupName) || !object(groupValue)) continue
      const disabled = groupValue.enabled === false
      commands.push(
        ...extractCommandsFromEventMap(groupValue, {
          group: groupName,
          disabled,
        }),
      )
    }
    return { commands }
  }

  if (doc.hooks === undefined) return { commands: [] }
  if (!object(doc.hooks)) {
    return { commands: [], error: 'hooks 字段必须是对象' }
  }
  return { commands: extractCommandsFromEventMap(doc.hooks) }
}

async function readOneHookFile(
  target: NativeTarget,
  spec: HookSpec,
): Promise<{ snapshot: GlobalHookSnapshot | null; warning?: string }> {
  let bytes: Buffer
  try {
    bytes = await readFile(spec.path)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      if (spec.optional) return { snapshot: null }
      const displayPath = await actualPath(spec.path).catch(() => spec.path)
      return {
        snapshot: {
          targetId: target.id,
          targetName: target.name,
          path: displayPath,
          exists: false,
          format: spec.format,
          events: [],
          commandCount: 0,
          commands: [],
        },
      }
    }
    const displayPath = await actualPath(spec.path).catch(() => spec.path)
    const reason = errorMessage(error)
    return {
      snapshot: {
        targetId: target.id,
        targetName: target.name,
        path: displayPath,
        exists: true,
        format: spec.format,
        events: [],
        commandCount: 0,
        commands: [],
        error: reason,
      },
      warning: `${target.name} 的全局 Hooks 配置（${displayPath}）无法读取：${reason}`,
    }
  }

  const displayPath = await actualPath(spec.path).catch(() => spec.path)
  let rawContent: string
  try {
    rawContent = utf8Text(bytes)
  } catch (error) {
    const reason = errorMessage(error)
    return {
      snapshot: {
        targetId: target.id,
        targetName: target.name,
        path: displayPath,
        exists: true,
        format: spec.format,
        events: [],
        commandCount: 0,
        commands: [],
        error: reason,
      },
      warning: `${target.name} 的全局 Hooks 配置（${displayPath}）无法读取：${reason}`,
    }
  }

  const lineCount = rawContent ? rawContent.split(/\r?\n/u).length : 0
  const parsed = parseHookDocument(rawContent, spec.format, spec.style)
  if (parsed.error) {
    return {
      snapshot: {
        targetId: target.id,
        targetName: target.name,
        path: displayPath,
        exists: true,
        format: spec.format,
        events: [],
        commandCount: 0,
        commands: [],
        lineCount,
        rawContent,
        error: parsed.error,
      },
      warning: `${target.name} 的全局 Hooks 配置（${displayPath}）无法解析：${parsed.error}`,
    }
  }

  const events = [...new Set(parsed.commands.map((item) => item.event))]
  return {
    snapshot: {
      targetId: target.id,
      targetName: target.name,
      path: displayPath,
      exists: true,
      format: spec.format,
      events,
      commandCount: parsed.commands.length,
      commands: parsed.commands,
      lineCount,
      rawContent,
    },
  }
}

export async function inspectTargetHooks({
  targets,
}: {
  targets: NativeTarget[]
}): Promise<{ hooks: GlobalHookSnapshot[]; warnings: string[] }> {
  const hooks: GlobalHookSnapshot[] = []
  const warnings: string[] = []

  for (const target of targets) {
    for (const spec of hookSpecsForTarget(target)) {
      const { snapshot, warning } = await readOneHookFile(target, spec)
      if (snapshot) hooks.push(snapshot)
      if (warning) warnings.push(warning)
    }
  }

  return { hooks, warnings }
}
