import { randomBytes } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { isRecord } from './json.js'

const SAFE_TARGET_ID_RE = /^[A-Za-z0-9._-]+$/u

function samePath(a: string, b: string): boolean {
  const normA = resolve(a)
  const normB = resolve(b)
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB
}

function isSafeChildFile(parentDir: string, filePath: string): boolean {
  const rel = relative(resolve(parentDir), resolve(filePath))
  return Boolean(
    rel && !rel.startsWith('..') && !rel.includes('/') && !rel.includes('\\'),
  )
}

async function isStalePluginRecord(
  record: unknown,
  installedPaths: string[],
  forceRemove: boolean,
): Promise<boolean> {
  // Standalone installer installed/upgraded this plugin on disk; any prior management record is stale.
  if (!forceRemove) return true
  if (!isRecord(record) || typeof record.path !== 'string' || !record.path) {
    return true
  }
  if (
    installedPaths.some((installed) =>
      samePath(installed, record.path as string),
    )
  ) {
    return true
  }
  return !(await lstat(record.path).catch(() => null))
}

async function pruneLedgerFile(options: {
  distDir: string
  filePath: string
  pluginName: string
  installedPaths: string[]
  forceRemove: boolean
  removeIfEmpty?: boolean
}): Promise<void> {
  const {
    distDir,
    filePath,
    pluginName,
    installedPaths,
    forceRemove,
    removeIfEmpty = false,
  } = options
  if (!isSafeChildFile(distDir, filePath)) return

  let info
  try {
    info = await lstat(filePath)
  } catch {
    return
  }
  if (!info.isFile() || info.isSymbolicLink()) return

  let parsed: unknown
  try {
    const raw = await readFile(filePath, 'utf8')
    parsed = JSON.parse(raw.replace(/^\uFEFF/u, ''))
  } catch {
    return
  }
  if (!isRecord(parsed)) return

  const targetLower = pluginName.toLowerCase()
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (
      key.startsWith('plugin:') &&
      key.slice('plugin:'.length).toLowerCase() === targetLower &&
      (await isStalePluginRecord(value, installedPaths, forceRemove))
    ) {
      changed = true
      continue
    }
    next[key] = value
  }
  if (!changed) return

  if (removeIfEmpty && Object.keys(next).length === 0) {
    await rm(filePath, { force: true }).catch(() => {})
    return
  }

  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  try {
    await writeFile(tmpPath, `${JSON.stringify(next)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    })
    await rename(tmpPath, filePath)
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
    if (code !== 'EEXIST') {
      await rm(tmpPath, { force: true }).catch(() => {})
    }
  }
}

/**
 * After the standalone installer installs, upgrades, or uninstalls a plugin,
 * prune stale `plugin:<name>` entries from `~/.agentweave/distribution/<target>.json`
 * (and its `.pending` journal) so management CLI does not trip on ghost paths,
 * stale hashes, or obsolete backup blobs. Silently skips missing/unparseable files.
 */
export async function cleanupStaleDistributionLedger(options: {
  home: string
  targetId: string
  pluginName: string
  installedPaths: string[]
  forceRemove?: boolean
}): Promise<void> {
  const { targetId, pluginName, installedPaths, forceRemove = false } = options
  if (
    !targetId ||
    targetId === '.' ||
    targetId === '..' ||
    !SAFE_TARGET_ID_RE.test(targetId)
  ) {
    return
  }
  if (!pluginName || (!forceRemove && installedPaths.length === 0)) return

  try {
    const absHome = resolve(options.home)
    const agentweaveDir = join(absHome, '.agentweave')
    const distDir = join(agentweaveDir, 'distribution')
    for (const dir of [agentweaveDir, distDir]) {
      const info = await lstat(dir).catch(() => null)
      if (!info || !info.isDirectory() || info.isSymbolicLink()) return
    }
    const ledgerPath = join(distDir, `${targetId}.json`)
    await pruneLedgerFile({
      distDir,
      filePath: ledgerPath,
      pluginName,
      installedPaths,
      forceRemove,
    })
    await pruneLedgerFile({
      distDir,
      filePath: `${ledgerPath}.pending`,
      pluginName,
      installedPaths,
      forceRemove,
      removeIfEmpty: true,
    })
  } catch {
    // Never affect standalone installation or uninstallation.
  }
}
