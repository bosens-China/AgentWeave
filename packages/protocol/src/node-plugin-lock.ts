import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rmdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const LOCK_WAIT_MS = 30_000
const EMPTY_LOCK_STALE_MS = 5_000

function code(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code
}

async function safeRmdir(dir: string): Promise<boolean> {
  try {
    await rmdir(dir)
    return true
  } catch (error) {
    const errCode = code(error)
    if (errCode === 'ENOENT' || errCode === 'ENOTEMPTY' || errCode === 'EEXIST') {
      return false
    }
    throw error
  }
}

async function release(lock: string, token: string) {
  // 先删除本次独有的标识；只有当前持有者能删除自己的标识，再用 rmdir 安全移除空锁目录。
  const removedToken = await safeRmdir(join(lock, token))
  if (removedToken) {
    await safeRmdir(lock)
  }
}

async function recoverExitedOwner(lock: string, host: string) {
  try {
    const info = await lstat(lock)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`同步锁路径异常，请检查 ${lock}`)
    }
    const entries = await readdir(lock)
    if (entries.length === 0) {
      // 若进程在 mkdir(lock) 与 mkdir(token) 之间意外终止，超过宽限期后安全清理空锁目录。
      if (Date.now() - info.mtimeMs > EMPTY_LOCK_STALE_MS) {
        await safeRmdir(lock)
      }
      return
    }
    if (entries.length !== 1) return
    const [owner] = entries
    const match = /^(\d+)-([0-9a-f-]{36})-(.+)$/u.exec(owner)
    if (!match || match[3] !== host) return
    try {
      process.kill(Number(match[1]), 0)
    } catch (error) {
      if (code(error) === 'ESRCH') {
        // 仅由成功删掉已退出 owner 标识的一方尝试移除空锁目录，避免误删新持有者刚创建的锁。
        const won = await safeRmdir(join(lock, owner))
        if (won) await safeRmdir(lock)
      }
    }
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error
  }
}

export async function underSyncLock<T>(home: string, run: () => Promise<T>) {
  await mkdir(home, { recursive: true })
  const lock = join(home, '.agentweave-sync.lock')
  const host = Buffer.from(hostname()).toString('hex')
  const token = `${process.pid}-${randomUUID()}-${host}`
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 })
      break
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error
      if (Date.now() >= deadline) {
        throw new Error(
          `其他安装或同步操作尚未结束，请稍后重试。若确认无其他 AgentWeave 进程在运行，可检查锁目录：${lock}`,
          { cause: error },
        )
      }
      await recoverExitedOwner(lock, host)
      await delay(75)
    }
  }
  try {
    await mkdir(join(lock, token), { mode: 0o700 })
  } catch (error) {
    await safeRmdir(lock).catch(() => {})
    throw error
  }
  try {
    return await run()
  } finally {
    await release(lock, token).catch(() => {})
  }
}
