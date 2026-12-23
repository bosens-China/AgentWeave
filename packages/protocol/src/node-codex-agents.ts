import { lstat, readdir, readFile, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const MANAGED_HEADER_PREFIX = '# managed-by: agentweave:'

export function codexAgentManagedHeader(pluginName: string): string {
  return `${MANAGED_HEADER_PREFIX}${pluginName}`
}

export function parseCodexAgentOwner(raw: string): string | null {
  const firstLine = raw
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/u, 1)[0]
    ?.trim()
  if (!firstLine || !firstLine.startsWith(MANAGED_HEADER_PREFIX)) return null
  const owner = firstLine.slice(MANAGED_HEADER_PREFIX.length).trim()
  return owner || null
}

export function isCodexAgentManagedByPlugin(
  raw: string,
  pluginName: string,
): boolean {
  const owner = parseCodexAgentOwner(raw)
  return owner !== null && owner.toLowerCase() === pluginName.toLowerCase()
}

export async function removeManagedCodexAgents(
  agentsDir: string,
  pluginName: string,
  dryRun: boolean,
): Promise<{
  found: boolean
  paths: string[]
  warnings: string[]
  removedItems: string[]
}> {
  const paths: string[] = []
  const warnings: string[] = []
  const removedItems: string[] = []
  let found = false

  let entries: import('node:fs').Dirent[]
  try {
    for (const dir of [dirname(agentsDir), agentsDir]) {
      const info = await lstat(dir)
      if (info.isSymbolicLink() || !info.isDirectory()) {
        warnings.push(
          `已跳过 Codex 子智能体清理，${dir} 是符号链接或不是普通目录`,
        )
        return { found: false, paths, warnings, removedItems }
      }
    }
    entries = await readdir(agentsDir, { withFileTypes: true })
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
    if (code === 'ENOENT') {
      return { found: false, paths, warnings, removedItems }
    }
    throw error
  }

  for (const entry of entries) {
    if (!entry.name.endsWith('.toml')) continue
    const filePath = join(agentsDir, entry.name)
    let info: import('node:fs').Stats
    try {
      info = await lstat(filePath)
    } catch {
      continue
    }
    if (info.isSymbolicLink() || !info.isFile()) continue
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch {
      continue
    }
    if (!isCodexAgentManagedByPlugin(raw, pluginName)) continue
    found = true
    paths.push(filePath)
    removedItems.push(`Codex 子智能体 ${entry.name}`)
    if (!dryRun) {
      await rm(filePath, { force: true })
    }
  }

  if (found && !dryRun) {
    try {
      const remaining = await readdir(agentsDir)
      if (remaining.length === 0) {
        await rmdir(agentsDir)
      }
    } catch {
      // Ignore non-empty or concurrently modified directory.
    }
  }

  return { found, paths, warnings, removedItems }
}
