import { readFile } from 'node:fs/promises'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Strip `//` line comments, `/* ... *\/` block comments, and trailing commas
 * outside JSON strings so JSONC config files (like `opencode.json`) parse
 * cleanly with zero runtime dependencies.
 */
function stripJsonc(input: string): string {
  let out = ''
  let i = 0
  let inString = false
  let escaped = false
  while (i < input.length) {
    const ch = input[i]
    const next = input[i + 1]
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      i += 2
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  // Remove trailing commas before `}` or `]` outside strings.
  let cleaned = ''
  inString = false
  escaped = false
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j]
    if (inString) {
      cleaned += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      continue
    }
    if (ch === ',') {
      let k = j + 1
      while (k < out.length && /\s/u.test(out[k])) k += 1
      if (out[k] === '}' || out[k] === ']') continue
    }
    cleaned += ch
  }
  return cleaned
}

export async function readJsonObjectOrEmpty(
  filePath: string,
): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return {}
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonc(raw.replace(/^\uFEFF/u, '')))
  } catch (error) {
    throw new Error(`目标 JSON 配置文件无法解析：${filePath}`, { cause: error })
  }
  if (!isRecord(parsed)) {
    throw new Error(`目标 JSON 配置文件根节点必须是对象：${filePath}`)
  }
  return parsed
}
