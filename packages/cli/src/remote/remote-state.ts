import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import lockfile from 'proper-lockfile'
import { optional, readTree, writeTree } from '../adapters/files.js'
import type { Tree } from '../adapters/types.js'
import { emptyTree, storeDirName } from '../central/workspace-layout.js'
import { errorCode } from '../errors.js'
import type { RemoteRuntimeState } from './types.js'

const REMOTE_STATE_FILE = '.remote-state.json'
const DAEMON_STOP_FILE = '.remote-daemon-stop'
const SWAP_JOURNAL_V2 = 'store-directory-swap-v2'

export function createDeviceId(): string {
  const host = hostname()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 24)
  const suffix = randomBytes(2).toString('hex')
  return `${host || 'device'}-${suffix}`
}

export function remoteStatePath(repositoryRoot: string): string {
  return join(repositoryRoot, REMOTE_STATE_FILE)
}

export function daemonStopFilePath(repositoryRoot: string): string {
  return join(repositoryRoot, DAEMON_STOP_FILE)
}

export async function requestDaemonStop(repositoryRoot: string): Promise<void> {
  await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
  await writeFile(daemonStopFilePath(repositoryRoot), `${Date.now()}\n`, 'utf8')
}

export async function hasDaemonStopRequest(repositoryRoot: string): Promise<boolean> {
  return Boolean(await optional(lstat, daemonStopFilePath(repositoryRoot)))
}

export async function clearDaemonStopRequest(repositoryRoot: string): Promise<void> {
  await rm(daemonStopFilePath(repositoryRoot), { force: true })
}

export async function readRemoteRuntimeState(
  repositoryRoot: string,
): Promise<RemoteRuntimeState> {
  try {
    const parsed = JSON.parse(
      await readFile(remoteStatePath(repositoryRoot), 'utf8'),
    ) as RemoteRuntimeState
    return {
      ...parsed,
      state: parsed.state ?? 'idle',
    }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { state: 'idle' }
    return { state: 'idle' }
  }
}

export async function writeRemoteRuntimeState(
  repositoryRoot: string,
  state: RemoteRuntimeState,
): Promise<void> {
  await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
  const tempPath = join(repositoryRoot, `.remote-state-${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    await rename(tempPath, remoteStatePath(repositoryRoot))
  } finally {
    await rm(tempPath, { force: true })
  }
}

export async function updateRemoteRuntimeState(
  repositoryRoot: string,
  updater: (current: RemoteRuntimeState) => RemoteRuntimeState,
): Promise<RemoteRuntimeState> {
  await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
  const release = await lockfile.lock(join(repositoryRoot, '.remote-state.lock'), {
    realpath: false,
    lockfilePath: join(repositoryRoot, '.remote-state.lock'),
    stale: 30_000,
    retries: { retries: 25, minTimeout: 20, maxTimeout: 150 },
  })
  try {
    const current = await readRemoteRuntimeState(repositoryRoot)
    const next = updater(current)
    await writeRemoteRuntimeState(repositoryRoot, next)
    return next
  } finally {
    await release()
  }
}

export async function readLocalStoreTree(repositoryRoot: string): Promise<Tree> {
  const storeDir = join(repositoryRoot, storeDirName)
  const info = await optional(lstat, storeDir)
  if (!info || !info.isDirectory()) return emptyTree()
  return readTree(storeDir)
}

export async function replaceStoreTree(
  repositoryRoot: string,
  nextTree: Tree,
): Promise<void> {
  await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
  const release = await lockfile.lock(join(repositoryRoot, '.workspace.lock'), {
    realpath: false,
    lockfilePath: join(repositoryRoot, '.workspace.lock'),
    stale: 120_000,
    retries: { retries: 50, minTimeout: 20, maxTimeout: 200 },
  })
  const storeDir = join(repositoryRoot, storeDirName)
  const backupDir = join(repositoryRoot, '.agentweave-previous')
  const journal = join(repositoryRoot, '.agentweave-swap')
  const stageDir = await mkdtemp(join(repositoryRoot, '.agentweave-stage-'))
  try {
    if (await optional(lstat, journal)) {
      const marker = await readFile(journal, 'utf8')
      if (marker !== SWAP_JOURNAL_V2) {
        throw new Error('中央仓库的恢复记录无法识别')
      }
      if (await optional(lstat, backupDir)) {
        if (await optional(lstat, storeDir)) await rm(backupDir, { recursive: true })
        else await rename(backupDir, storeDir)
      }
      await rm(journal, { force: true })
    } else if (await optional(lstat, backupDir)) {
      throw new Error(`仓库暂存位置已被占用：${backupDir}`)
    }

    await writeTree(stageDir, nextTree.files, nextTree.modes)
    await writeFile(journal, SWAP_JOURNAL_V2, { flag: 'wx', mode: 0o600 })
    const exists = Boolean(await optional(lstat, storeDir))
    if (exists) await rename(storeDir, backupDir)
    try {
      await rename(stageDir, storeDir)
    } catch (error) {
      if (exists) await rename(backupDir, storeDir)
      await rm(journal, { force: true })
      throw error
    }
    if (exists) await rm(backupDir, { recursive: true, force: true })
    await rm(journal, { force: true })
  } finally {
    await rm(stageDir, { recursive: true, force: true })
    await release()
  }
}
