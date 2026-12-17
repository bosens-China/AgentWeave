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
  busyCode: '' as '' | 'EPERM' | 'EBUSY',
  busyRemaining: 0,
  blockStageRm: false,
  stagePathsSeen: [] as string[],
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (from.includes('.agentweave-install-')) {
        failure.stagePathsSeen.push(from)
      }
      if (to === failure.destination && from.includes('.agentweave-install-')) {
        if (failure.busyCode && basename(from) === 'new') {
          if (failure.busyRemaining !== 0) {
            if (failure.busyRemaining > 0) failure.busyRemaining--
            const err = Object.assign(
              new Error(`simulated ${failure.busyCode}`),
              { code: failure.busyCode, syscall: 'rename', path: from },
            )
            throw err
          }
        } else if (basename(from) !== 'backup' || failure.restore) {
          throw new Error('simulated rename failure')
        }
      }
      return fs.rename(from, to)
    },
    rm: async (
      target: Parameters<typeof fs.rm>[0],
      opts?: Parameters<typeof fs.rm>[1],
    ) => {
      if (
        failure.blockStageRm &&
        String(target).includes('.agentweave-install-')
      ) {
        throw Object.assign(new Error('simulated busy stage rm'), {
          code: 'EPERM',
          path: String(target),
        })
      }
      return fs.rm(target, opts)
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
  failure.busyCode = ''
  failure.busyRemaining = 0
  failure.blockStageRm = false
  failure.stagePathsSeen = []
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
      const tmpRoot = join(home, '.agentweave/tmp')
      const stage = (await readdir(tmpRoot)).find((name) =>
        name.startsWith('.agentweave-install-'),
      )
      expect(stage).toBeDefined()
      expect(
        await readFile(join(tmpRoot, stage!, 'backup/old.txt'), 'utf8'),
      ).toBe('old')
    } else {
      expect(await readFile(join(dest, 'old.txt'), 'utf8')).toBe('old')
    }
  },
)

it('stages outside target container and retries transient EPERM on staged rename', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-install-test-'))
  dirs.push(root)
  const buildDir = join(root, 'build')
  const home = join(root, 'home')
  const dest = join(home, '.test/demo')
  await mkdir(join(buildDir, 'test/demo'), { recursive: true })
  await writeFile(join(buildDir, 'test/demo/new.txt'), 'fresh-v1')

  failure.destination = dest
  failure.busyCode = 'EPERM'
  failure.busyRemaining = 2

  const output = await installFromBuildManifest({
    buildDir,
    home,
    manifest,
    targets: ['test'],
  })
  expect(output.results).toHaveLength(1)
  expect(output.results[0].warnings).toEqual([])
  expect(await readFile(join(dest, 'new.txt'), 'utf8')).toBe('fresh-v1')
  expect(failure.stagePathsSeen.length).toBeGreaterThanOrEqual(3)
  expect(
    failure.stagePathsSeen.every((p) =>
      p.startsWith(join(home, '.agentweave', 'tmp')),
    ),
  ).toBe(true)
})

it('falls back to in-place writes when staged rename hits persistent EPERM on fresh install and upgrade', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-install-test-'))
  dirs.push(root)
  const buildDir = join(root, 'build')
  const home = join(root, 'home')
  const dest = join(home, '.test/demo')
  await mkdir(join(buildDir, 'test/demo'), { recursive: true })
  await writeFile(join(buildDir, 'test/demo/a.txt'), 'v1')
  await writeFile(join(buildDir, 'test/demo/remove-later.txt'), 'temp')

  // Fresh install with persistent EPERM on stagedDir -> destDir
  failure.destination = dest
  failure.busyCode = 'EPERM'
  failure.busyRemaining = -1
  failure.blockStageRm = true

  const first = await installFromBuildManifest({
    buildDir,
    home,
    manifest,
    targets: ['test'],
  })
  expect(first.cleanupPending).toBe(true)
  expect(await readFile(join(dest, 'a.txt'), 'utf8')).toBe('v1')
  expect(await readFile(join(dest, 'remove-later.txt'), 'utf8')).toBe('temp')

  // Upgrade with persistent EPERM on stagedDir -> destDir: replaces a.txt, adds b.txt, deletes remove-later.txt
  failure.blockStageRm = false
  await rm(join(buildDir, 'test/demo/remove-later.txt'))
  await writeFile(join(buildDir, 'test/demo/a.txt'), 'v2')
  await writeFile(join(buildDir, 'test/demo/b.txt'), 'added')

  const second = await installFromBuildManifest({
    buildDir,
    home,
    manifest,
    targets: ['test'],
  })
  expect(second.results[0].filesWritten).toBe(2)
  expect(await readFile(join(dest, 'a.txt'), 'utf8')).toBe('v2')
  expect(await readFile(join(dest, 'b.txt'), 'utf8')).toBe('added')
  await expect(
    readFile(join(dest, 'remove-later.txt'), 'utf8'),
  ).rejects.toThrow()
})
