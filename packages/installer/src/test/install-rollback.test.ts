import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BuildManifest } from '@agentweave/protocol'
import { installFromBuildManifest } from '../execute.js'

const failure = vi.hoisted(() => ({
  destination: '',
  restore: false,
  write: false,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (to === failure.destination && from.includes('.agentweave-install-')) {
        if (basename(from) !== 'backup' || failure.restore)
          throw new Error('simulated rename failure')
      }
      return fs.rename(from, to)
    },
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      if (failure.write && String(args[0]).includes('.agentweave-install-'))
        throw new Error('simulated write failure')
      return fs.writeFile(...args)
    },
  }
})

const dirs: string[] = []
afterEach(async () => {
  failure.destination = ''
  failure.restore = false
  failure.write = false
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

const manifest: BuildManifest = {
  version: 2,
  pluginName: 'demo',
  sourceDir: '.',
  outDir: '.',
  targets: [
    {
      targetId: 'test',
      dir: 'test/demo',
      files: 1,
      warnings: [],
      install: {
        targetName: 'Test',
        method: 'package',
        supported: true,
        steps: [{ type: 'copy-dir', to: '~/.test/demo' }],
      },
    },
  ],
}

it.each(['write', 'rename', 'restore'] as const)(
  'preserves old files on %s failure',
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), 'agentweave-install-test-'))
    dirs.push(root)
    const buildDir = join(root, 'build')
    const home = join(root, 'home')
    const dest = join(home, '.test/demo')
    await mkdir(join(buildDir, 'test/demo'), { recursive: true })
    await mkdir(dest, { recursive: true })
    await writeFile(join(buildDir, 'test/demo/new.txt'), 'new')
    await writeFile(join(dest, 'old.txt'), 'old')
    failure.destination = dest
    failure.write = mode === 'write'
    failure.restore = mode === 'restore'
    await expect(
      installFromBuildManifest({ buildDir, home, manifest, targets: ['test'] }),
    ).rejects.toThrow(mode === 'restore' ? '备份保留在' : 'simulated')
    if (mode === 'restore') {
      const stage = (await readdir(join(home, '.test'))).find((name) =>
        name.startsWith('.agentweave-install-'),
      )
      expect(stage).toBeDefined()
      expect(
        await readFile(join(home, '.test', stage!, 'backup/old.txt'), 'utf8'),
      ).toBe('old')
    } else {
      expect(await readFile(join(dest, 'old.txt'), 'utf8')).toBe('old')
    }
  },
)
