export const PI_MANIFEST_PATH_KEYS = [
  'extensions',
  'skills',
  'prompts',
  'themes',
] as const

type PiFileRule = {
  negated: boolean
  match: (path: string) => boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function compilePathMatcher(
  raw: string,
): ((path: string) => boolean) | null {
  let pattern = raw.trim().replace(/\\/gu, '/').replace(/\/+/gu, '/')
  if (!pattern) return null
  if (pattern === '.' || pattern === './' || pattern === '/') return () => true
  pattern = pattern.replace(/^(?:\.\/|\/)+/u, '')
  const dirOnly = pattern.endsWith('/')
  pattern = pattern.replace(/\/+$/u, '')
  if (!pattern || pattern === '.') return () => true
  if (!pattern.includes('*') && !pattern.includes('?')) {
    const prefix = `${pattern}/`
    return dirOnly
      ? (path) => path.startsWith(prefix)
      : (path) => path === pattern || path.startsWith(prefix)
  }
  pattern = pattern
    .replace(/\*{3,}/gu, '**')
    .replace(/(?:\*\*\/)+/gu, '**/')
    .replace(/(?:\/\*\*)+$/u, '/**')
  let out = ''
  for (let i = 0; i < pattern.length; ) {
    if (pattern.startsWith('**/', i)) {
      out += '(?:.+/)?'
      i += 3
    } else if (pattern.startsWith('/**', i) && i + 3 === pattern.length) {
      out += '(?:/.*)?'
      i += 3
    } else if (pattern.startsWith('**', i)) {
      out += '.*'
      i += 2
    } else if (pattern[i] === '*') {
      out += '[^/]*'
      i += 1
    } else if (pattern[i] === '?') {
      out += '[^/]'
      i += 1
    } else {
      out += pattern[i].replace(/[.+^${}()|[\]\\]/gu, '\\$&')
      i += 1
    }
  }
  const re = new RegExp(dirOnly ? `^${out}/` : `^${out}(?:/.*)?$`, 'u')
  return (path) => re.test(path)
}

function parsePiFileRules(entries: unknown[]): PiFileRule[] {
  const rules: PiFileRule[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (!trimmed) continue
    const negated = trimmed.startsWith('!')
    const match = compilePathMatcher(negated ? trimmed.slice(1) : trimmed)
    if (match) rules.push({ negated, match })
  }
  return rules
}

function evaluatePiFileRules(rules: PiFileRule[], path: string) {
  let included = false
  let excludedByNegation = false
  for (const rule of rules) {
    if (!rule.match(path)) continue
    included = !rule.negated
    excludedByNegation = rule.negated
  }
  return { included, excludedByNegation }
}

export function buildPiFileFilter(
  rawManifestBase64: string | undefined,
  manifestFile: string,
  decodeJson: (base64: string) => Record<string, unknown>,
): ((path: string) => boolean) | null {
  if (!rawManifestBase64) return null
  let parsed: Record<string, unknown>
  try {
    parsed = decodeJson(rawManifestBase64)
  } catch {
    return null
  }
  if (
    !Array.isArray(parsed.files) ||
    parsed.files.length === 0 ||
    !parsed.files.every((entry): entry is string => typeof entry === 'string')
  ) {
    return null
  }
  const rules = parsePiFileRules(parsed.files)
  if (!rules.length) return null

  const piRuleGroups: PiFileRule[][] = []
  if (isRecord(parsed.pi)) {
    for (const key of PI_MANIFEST_PATH_KEYS) {
      const entries = parsed.pi[key]
      if (!Array.isArray(entries)) continue
      const group = parsePiFileRules(entries)
      if (group.length) piRuleGroups.push(group)
    }
  }

  return (path: string) => {
    if (path === manifestFile) return true
    const { included, excludedByNegation } = evaluatePiFileRules(rules, path)
    return (
      included ||
      (!excludedByNegation &&
        piRuleGroups.some((group) => evaluatePiFileRules(group, path).included))
    )
  }
}
