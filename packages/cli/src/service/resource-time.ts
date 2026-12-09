import type { Resource } from '@agentweave/protocol'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { keyOf } from '../adapters/files.js'

async function latestTreeMtimeMs(path: string): Promise<number | undefined> {
  try {
    const info = await stat(path)
    let latest = info.mtimeMs
    if (!info.isDirectory()) return latest
    const entries = await readdir(path, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.git')) continue
      const childPath = join(path, entry.name)
      const childMtime = await latestTreeMtimeMs(childPath)
      if (childMtime !== undefined && childMtime > latest) latest = childMtime
    }
    return latest
  } catch {
    return undefined
  }
}

async function fileMtime(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    const mtimeMs = await latestTreeMtimeMs(path)
    if (mtimeMs !== undefined) return new Date(mtimeMs).toISOString()
  }
  return undefined
}

export async function readResourceUpdatedAt(
  workspacePath: string,
  resources: Resource[],
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    resources.map(async (resource): Promise<[string, string] | null> => {
      const paths =
        resource.kind === 'skill'
          ? [
              join(workspacePath, 'skills', resource.id),
              join(workspacePath, 'skills', resource.id, 'SKILL.md'),
            ]
          : resource.kind === 'plugin'
            ? [join(workspacePath, 'plugins', resource.id)]
            : resource.kind === 'instructions'
              ? [
                  join(workspacePath, 'instructions', `${resource.id}.md`),
                  join(workspacePath, 'AGENTS.md'),
                ]
              : [
                  join(workspacePath, 'mcp', `${resource.id}.json`),
                  join(workspacePath, 'config.toml'),
                ]
      const updatedAt = await fileMtime(paths)
      return updatedAt ? [keyOf(resource), updatedAt] : null
    }),
  )
  return Object.fromEntries(
    entries.filter((entry): entry is [string, string] => entry !== null),
  )
}
