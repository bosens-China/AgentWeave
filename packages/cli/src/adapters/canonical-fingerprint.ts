import { fingerprint, sortedObject } from './files.js'
import type { Tree } from './types.js'

const NORMALIZABLE_TEXT_EXTS = [
  '.md',
  '.mdc',
  '.txt',
  '.yaml',
  '.yml',
  '.toml',
] as const

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

function isNormalizableTextPath(path: string): boolean {
  const lower = path.toLowerCase()
  return NORMALIZABLE_TEXT_EXTS.some((ext) => lower.endsWith(ext))
}

function decodeStrictUtf8(base64: string): string | null {
  try {
    return strictUtf8.decode(Buffer.from(base64, 'base64'))
  } catch {
    return null
  }
}

export function semanticFileValue(path: string, base64: string): unknown {
  if (path.toLowerCase().endsWith('.json')) {
    const text = decodeStrictUtf8(base64)
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/u, ''))
        return { kind: 'json', value: sortedObject(parsed) }
      } catch {
        // Malformed JSON MUST NOT be normalized; fall through to strict raw comparison.
      }
    }
    return { kind: 'raw', bytes: base64 }
  }

  if (isNormalizableTextPath(path)) {
    const text = decodeStrictUtf8(base64)
    if (text !== null) {
      return {
        kind: 'text',
        value: text
          .replace(/^\uFEFF/u, '')
          .replace(/\r\n/g, '\n')
          .replace(/\n+$/u, ''),
      }
    }
    return { kind: 'raw', bytes: base64 }
  }

  return { kind: 'raw', bytes: base64 }
}

/**
 * Computes a semantic fingerprint over a file tree (`files` + `modes`).
 * Whitespace, key ordering, BOM, and trailing newlines are ignored ONLY for
 * files whose syntax parses cleanly (valid JSON / valid UTF-8 text).
 * Malformed JSON and binary/script files are always compared byte-for-byte.
 */
export function semanticTreeFingerprint(tree: {
  files?: Tree['files']
  modes?: Record<string, number>
}): string {
  const files = tree.files ?? {}
  const modes = tree.modes ?? {}
  const entries = Object.keys(files)
    .sort()
    .map((path) => [
      path,
      semanticFileValue(path, files[path]),
      modes[path] ?? 0,
    ])
  return fingerprint(entries)
}
