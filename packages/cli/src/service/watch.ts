import { mkdir } from 'node:fs/promises'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'

export async function watchRepository(
  repositoryRoot: string,
  changed: () => void,
) {
  await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
  const adaptersRoot = join(repositoryRoot, 'adapters')
  // Every local mutation holds this lock, including writes from a separate CLI process.
  const lock = '.operation.lock'
  let timer: ReturnType<typeof setTimeout> | undefined
  let adaptersWatcher: FSWatcher | undefined

  const trigger = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!existsSync(join(repositoryRoot, lock))) changed()
    }, 80)
  }

  const ensureAdaptersWatcher = () => {
    if (adaptersWatcher || !existsSync(adaptersRoot)) return
    try {
      adaptersWatcher = watch(adaptersRoot, () => {
        trigger()
      })
    } catch {
      adaptersWatcher = undefined
    }
  }

  ensureAdaptersWatcher()

  const watcher = watch(repositoryRoot, (_event, name) => {
    if (name === 'adapters') {
      ensureAdaptersWatcher()
      trigger()
      return
    }
    if (
      name !== lock &&
      name !== 'store' &&
      name !== 'agentweave-settings.json'
    )
      return
    trigger()
  })
  return () => {
    watcher.close()
    adaptersWatcher?.close()
    clearTimeout(timer)
  }
}
