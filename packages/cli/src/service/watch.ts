import { mkdir } from 'node:fs/promises'
import { existsSync, watch } from 'node:fs'
import { join } from 'node:path'

export async function watchRepository(
  repositoryRoot: string,
  changed: () => void,
) {
  await mkdir(repositoryRoot, { recursive: true, mode: 0o700 })
  // Every local mutation holds this lock, including writes from a separate CLI process.
  const lock = '.operation.lock'
  let timer: ReturnType<typeof setTimeout> | undefined
  const watcher = watch(repositoryRoot, (_event, name) => {
    if (
      name !== lock &&
      name !== 'codex' &&
      name !== 'agentweave-settings.json'
    )
      return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!existsSync(join(repositoryRoot, lock))) changed()
    }, 80)
  })
  return () => {
    watcher.close()
    clearTimeout(timer)
  }
}
