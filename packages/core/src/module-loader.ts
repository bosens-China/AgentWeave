import { createJiti } from 'jiti'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function resolveSelfCoreEntry(): string | undefined {
  const currentDir = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    join(currentDir, 'index.mjs'),
    join(currentDir, 'index.js'),
    join(currentDir, '../dist/index.mjs'),
    join(currentDir, 'index.ts'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  try {
    return createRequire(import.meta.url).resolve('@agentweave/core')
  } catch {
    return undefined
  }
}

export type LoadTsModuleOptions = {
  /** Extra module aliases (merged over built-in `@agentweave/core` host alias). */
  alias?: Record<string, string>
}

const moduleCache = new Map<string, { mtimeMs: number; value: unknown }>()

/**
 * Load any TypeScript or JavaScript module at runtime (local files, unpacked
 * adapter directories, or pure-TS npm packages inside `node_modules/`) via jiti.
 * Results are cached by file `mtimeMs` so repeated reads stay instant while
 * edits on disk reload cleanly.
 */
export async function loadTsModule<T = Record<string, unknown>>(
  filePath: string,
  options?: LoadTsModuleOptions,
): Promise<T> {
  const absPath = resolve(filePath)
  const selfCore = resolveSelfCoreEntry()
  const alias: Record<string, string> = {
    ...(selfCore ? { '@agentweave/core': selfCore } : {}),
    ...(options?.alias ?? {}),
  }
  const cacheKey = JSON.stringify([absPath, alias])
  const mtimeMs = (await stat(absPath)).mtimeMs
  const cached = moduleCache.get(cacheKey)
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.value as T
  }

  const jiti = createJiti(absPath, {
    moduleCache: false,
    interopDefault: false,
    ...(Object.keys(alias).length ? { alias } : {}),
  })
  const loaded = (await jiti.import(absPath)) as T
  moduleCache.set(cacheKey, { mtimeMs, value: loaded })
  return loaded
}
