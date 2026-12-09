export const DEFAULT_INSTRUCTION_BLOCK_ID = 'agentweave'
export const INSTRUCTION_BLOCK_START = '<!-- agentweave:start -->'
export const INSTRUCTION_BLOCK_END = '<!-- agentweave:end -->'

const BLOCK_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function blockMarkers(blockId = DEFAULT_INSTRUCTION_BLOCK_ID) {
  if (!BLOCK_ID_PATTERN.test(blockId)) {
    throw new Error(`无效的指令区块标识：${blockId}`)
  }
  const escaped = escapeRegExp(blockId)
  return {
    start: `<!-- ${blockId}:start -->`,
    end: `<!-- ${blockId}:end -->`,
    startLine: new RegExp(
      `^[ \\t]*<!--\\s*${escaped}:start\\s*-->[ \\t]*$`,
      'gm',
    ),
    endLine: new RegExp(`^[ \\t]*<!--\\s*${escaped}:end\\s*-->[ \\t]*$`, 'gm'),
  }
}

export function normalizeInstructionText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n+$/, '')
}

export function instructionsMatch(a: string, b: string): boolean {
  return normalizeInstructionText(a) === normalizeInstructionText(b)
}

export type ManagedBlockMatch =
  | { found: false }
  | {
      found: true
      content: string
      startIndex: number
      endIndex: number
    }

export function extractManagedBlock(
  raw: string,
  blockId = DEFAULT_INSTRUCTION_BLOCK_ID,
): ManagedBlockMatch {
  const { start, end, startLine, endLine } = blockMarkers(blockId)
  const starts = [...raw.matchAll(startLine)]
  const ends = [...raw.matchAll(endLine)]
  if (!starts.length && !ends.length) return { found: false }
  if (starts.length !== 1 || ends.length !== 1) {
    throw new Error(
      `全局指令文件中的 ${start} / ${end} 标记不完整或重复，请手动修复后再同步`,
    )
  }
  const startMatch = starts[0]
  const endMatch = ends[0]
  const startIndex = startMatch.index!
  const endLineStart = endMatch.index!
  const startLineEnd = startIndex + startMatch[0].length
  if (endLineStart < startLineEnd) {
    throw new Error(
      `全局指令文件中的 ${end} 出现在 ${start} 之前，请手动修复后再同步`,
    )
  }
  const endIndex = endLineStart + endMatch[0].length
  const inner = raw
    .slice(startLineEnd, endLineStart)
    .replace(/\r\n/g, '\n')
    .replace(/^\n|\n$/g, '')
  return {
    found: true,
    content: inner,
    startIndex,
    endIndex,
  }
}

export function formatManagedBlock(
  content: string,
  blockId = DEFAULT_INSTRUCTION_BLOCK_ID,
): string {
  const { start, end, startLine, endLine } = blockMarkers(blockId)
  const body = normalizeInstructionText(content)
  if (body.search(startLine) !== -1 || body.search(endLine) !== -1) {
    throw new Error(`全局指令正文不能包含保留标记行 ${start} 或 ${end}`)
  }
  return body ? `${start}\n${body}\n${end}` : `${start}\n${end}`
}

export function upsertManagedBlock(
  existingRaw: string | null,
  content: string,
  blockId = DEFAULT_INSTRUCTION_BLOCK_ID,
): { text: string; mode: 'create' | 'update' | 'wrap' | 'append' } {
  const match =
    existingRaw === null ? null : extractManagedBlock(existingRaw, blockId)
  const blockStart = match?.found ? match.startIndex : 0
  const eol = existingRaw?.slice(blockStart).match(/\r?\n/)?.[0] ?? '\n'
  const block = formatManagedBlock(content, blockId).replaceAll('\n', eol)
  if (existingRaw === null || !existingRaw.trim()) {
    return { text: block + eol, mode: 'create' }
  }
  if (match?.found) {
    const before = existingRaw.slice(0, match.startIndex)
    const after = existingRaw.slice(match.endIndex)
    return { text: before + block + after, mode: 'update' }
  }
  if (instructionsMatch(existingRaw, content)) {
    return { text: block + eol, mode: 'wrap' }
  }
  const separator = existingRaw.endsWith('\n') ? '' : eol
  return { text: existingRaw + separator + block + eol, mode: 'append' }
}

export function removeManagedBlock(
  existingRaw: string,
  blockId = DEFAULT_INSTRUCTION_BLOCK_ID,
): {
  found: boolean
  text: string
  empty: boolean
} {
  const match = extractManagedBlock(existingRaw, blockId)
  if (!match.found) {
    return { found: false, text: existingRaw, empty: !existingRaw.trim() }
  }
  const before = existingRaw.slice(0, match.startIndex)
  const after = existingRaw.slice(match.endIndex).replace(/^\r?\n/u, '')
  const text = before + after
  const empty = !text.trim()
  return { found: true, text: empty ? '' : text, empty }
}
