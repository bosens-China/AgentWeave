import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { applyFileOperations, pathState } from '../adapters/files.js'

const sim = vi.hoisted(() => ({
  destination: '',
  busyRemaining: 0,
  busyCode: 'EPERM' as 'EPERM' | 'EXDEV',
  stagePathsSeen: [] as string[],
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (from.includes('.agentweave-sync-')) {
        sim.stagePathsSeen.push(from)
      }
      if (
        (to === sim.destination || from === sim.destination) &&
        (from.includes('.agentweave-sync-') ||
          to.includes('.agentweave-sync-')) &&
        (sim.busyCode === 'EXDEV' || basename(from) === 'after') &&
        sim.busyRemaining !== 0
      ) {
        if (sim.busyRemaining > 0) sim.busyRemaining--
        throw Object.assign(new Error(`simulated ${sim.busyCode}`), {
          code: sim.busyCode,
          syscall: 'rename',
          path: from,
        })
      }
      return fs.rename(from, to)
    },
  }
})

const dirs: string[] = []
afterEach(async () => {
  sim.destination = ''
  sim.busyRemaining = 0
  sim.busyCode = 'EPERM'
  sim.stagePathsSeen = []
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

it('stages sync outside host directory and falls back to in-place sync when staged rename hits EPERM', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-apply-busy-'))
  dirs.push(home)
  const dest = join(home, '.gemini/config/plugins/loci')
  sim.destination = dest
  sim.busyRemaining = -1

  // Fresh install with persistent EPERM on staged rename
  const warnings: string[] = []
  await applyFileOperations(
    home,
    [
      {
        path: dest,
        expected: null,
        files: {
          'plugin.json': Buffer.from('{"name":"loci"}').toString('base64'),
          'obsolete.txt': Buffer.from('v1').toString('base64'),
        },
      },
    ],
    { warnings, targetId: 'antigravity', targetName: 'Antigravity' },
  )

  expect(
    sim.stagePathsSeen.every((p) =>
      p.startsWith(join(home, '.agentweave', 'tmp')),
    ),
  ).toBe(true)
  expect(await readFile(join(dest, 'plugin.json'), 'utf8')).toBe(
    '{"name":"loci"}',
  )
  expect(await readFile(join(dest, 'obsolete.txt'), 'utf8')).toBe('v1')
  expect(warnings.some((w) => w.includes('原地增量更新'))).toBe(true)

  // Upgrade with transient EPERM (2 retries then succeeds)
  sim.busyRemaining = 2
  const expected = await pathState(dest)
  const upgradeWarnings: string[] = []
  await applyFileOperations(
    home,
    [
      {
        path: dest,
        expected,
        files: {
          'plugin.json': Buffer.from('{"name":"loci","v":2}').toString(
            'base64',
          ),
          'added.txt': Buffer.from('new').toString('base64'),
        },
      },
    ],
    {
      warnings: upgradeWarnings,
      targetId: 'antigravity',
      targetName: 'Antigravity',
    },
  )

  expect(await readFile(join(dest, 'plugin.json'), 'utf8')).toBe(
    '{"name":"loci","v":2}',
  )
  expect(await readFile(join(dest, 'added.txt'), 'utf8')).toBe('new')
  await expect(readFile(join(dest, 'obsolete.txt'), 'utf8')).rejects.toThrow()
  expect(upgradeWarnings).toEqual([])
})

it('rolls back staged-save + in-place fallback cleanly when a later batch op fails, and supports EXDEV text fallback', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-apply-rollback-'))
  dirs.push(home)
  const dest = join(home, '.gemini/config/plugins/loci')
  const second = join(home, '.gemini/config/plugins/other')
  await mkdir(dest, { recursive: true })
  await mkdir(second, { recursive: true })
  await writeFile(join(dest, 'plugin.json'), '{"v":1}')
  await writeFile(join(second, 'keep.txt'), 'ok')

  // First op moves old dest to stage.before (stage.saved = true), then hits EPERM on after->dest
  // and completes via runInPlaceFallback; second op fails fingerprint check -> must restore v1!
  sim.destination = dest
  sim.busyCode = 'EPERM'
  sim.busyRemaining = -1

  await expect(
    applyFileOperations(home, [
      {
        path: dest,
        expected: await pathState(dest),
        files: {
          'plugin.json': Buffer.from('{"v":2}').toString('base64'),
          'extra.txt': Buffer.from('extra').toString('base64'),
        },
      },
      {
        path: second,
        expected: await pathState(second),
        verifyTree: true,
        beforeFingerprint: 'mismatch-to-trigger-rollback',
        files: {
          'keep.txt': Buffer.from('changed').toString('base64'),
        },
      },
    ]),
  ).rejects.toThrow('同步目标内容已变化')

  expect(await readFile(join(dest, 'plugin.json'), 'utf8')).toBe('{"v":1}')
  await expect(readFile(join(dest, 'extra.txt'), 'utf8')).rejects.toThrow()

  // Text file update hitting EXDEV backs up via copyFile and writes in place
  const textFile = join(home, '.gemini/settings.json')
  await writeFile(textFile, '{"old":true}')
  sim.destination = textFile
  sim.busyCode = 'EXDEV'
  sim.busyRemaining = -1

  await applyFileOperations(home, [
    {
      path: textFile,
      expected: await pathState(textFile),
      text: '{"updated":true}\n',
    },
  ])
  expect(await readFile(textFile, 'utf8')).toBe('{"updated":true}\n')
})
