import type { StandardHookHandler } from '@agentweave/protocol'
import type { TargetCompileSpec } from '../types.js'

// Only a complete top-level alternative can be an alias. Leave literal pipes,
// character classes and groups in an author's regex untouched.
export function alternatives(pattern: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '\\') i++
    else if (inClass) inClass = char !== ']'
    else if (char === '[') inClass = true
    else if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === '|' && depth === 0) {
      parts.push(pattern.slice(start, i))
      start = i + 1
    }
  }
  return [...parts, pattern.slice(start)]
}

export function resolveToolHandler(
  handler: StandardHookHandler,
  target: TargetCompileSpec,
  pluginName: string,
  warnings: string[],
): StandardHookHandler {
  const { matcher: override, ...extras } = handler.options?.[target.id] ?? {}
  const pattern = typeof override === 'string' ? override : handler.matcher
  const result =
    override === undefined
      ? handler
      : { ...handler, options: { [target.id]: extras } }
  if (!pattern) return { ...result, matcher: undefined }

  const portable = target.hooksFormat === 'portable'
  const missing = new Set<string>()
  const matcher = pattern.includes('@')
    ? alternatives(pattern)
        .map((part) => {
          const alias = part.trim()
          if (!/^@[a-zA-Z][\w-]*$/.test(alias)) return part
          const name = alias.slice(1)
          const map = target.hookToolAliases
          if (!portable && map && Object.hasOwn(map, name) && map[name]?.trim())
            return map[name]
          missing.add(alias)
          return ''
        })
        .join('|')
    : pattern

  if (!portable && !missing.size) return { ...result, matcher }

  const reason = portable
    ? `便携 Hooks 格式不支持 matcher（${pattern}）`
    : `未映射工具别名 ${[...missing].join('、')}`
  const warning = `${pluginName} → ${target.name}：${reason}，已改为对所有工具触发。请在脚本中检查 tool_name。`
  if (!warnings.includes(warning)) warnings.push(warning)
  return { ...result, matcher: undefined }
}
