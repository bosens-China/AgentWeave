import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach } from 'vitest'

export const exec = promisify(execFile)
export const cliEntry = resolve(import.meta.dirname, '../../cli.ts')
export const tsxBin = resolve(
  import.meta.dirname,
  '../../../../../node_modules/.bin/tsx',
)
const tempDirs: string[] = []

export async function makeTempDir(prefix = 'agentweave-core-cli-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})
