import { watch } from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  applyPluginCleanup,
  inspectPluginCleanup,
  recordPendingCleanup,
  underSyncLock,
} from '@agentweave/protocol/node'
import { runInstallerCli } from '../cli.js'
import { makeTempDir, createAndBuildPluginRepo } from './installer-fixture.js'
import { piRegistration } from '../pi-registration.js'
import { writeTreeFiles, writeTreeFilesDetailed } from '../snapshot.js'

it('keeps a watched directory untouched on a no-op and updates same-version changes', async () => {
  const home = await makeTempDir()
  const dir = join(home, 'plugin')
  const source = { files: { 'file.md': Buffer.from('first') }, modes: {} }
  expect(await writeTreeFiles(dir, source)).toBe(1)
  expect(await writeTreeFiles(dir, source)).toBe(0)
  source.files['file.md'] = Buffer.from('other')
  expect(await writeTreeFiles(dir, source)).toBe(1)
  expect(await readFile(join(dir, 'file.md'), 'utf8')).toBe('other')
})

it('continues independent targets, returns structured failures and leaves external links intact', async () => {
  const home = await makeTempDir()
  const repo = join(home, 'repo')
  await createAndBuildPluginRepo(repo)
  const container = join(home, '.cursor/plugins/local')
  await mkdir(container, { recursive: true })
  const foreign = join(home, 'foreign')
  await mkdir(foreign)
  await writeFile(join(foreign, 'keep'), 'x')
  await symlink(foreign, join(container, 'demo-kit'), 'junction')
  const messages: string[] = []
  await expect(
    runInstallerCli({
      home,
      argv: [repo, '-t', 'cursor,antigravity', '-y', '--json'],
      log: (s) => messages.push(s),
    }),
  ).rejects.toThrow('符号链接')
  expect(messages).toHaveLength(1)
  expect(JSON.parse(messages[0])).toMatchObject({
    failures: [{ targetId: 'cursor' }],
    results: [{ targetId: 'antigravity' }],
  })
  expect(await readFile(join(foreign, 'keep'), 'utf8')).toBe('x')
})

it('preserves Pi registration options and ignores foreign lookalikes', async () => {
  const home = await makeTempDir()
  const dest = join(home, '.pi/agent/agentweave-packages/kit')
  const old = dest + '-0123456789abcdef'
  const other = dest + '-1111111111111111'
  await mkdir(old, { recursive: true })
  await mkdir(other)
  await writeFile(join(old, '.agentweave-package.json'), '{"id":"kit"}')
  await writeFile(join(other, '.agentweave-package.json'), '{"id":"different"}')
  const settings = [
    other,
    { source: old, skills: ['foo'] },
    '~/.pi/agent/agentweave-packages/kit',
  ]
  const next = await piRegistration(settings, home, 'kit', dest)
  expect(next.packages).toEqual([other, { source: dest, skills: ['foo'] }])
  expect(
    (await piRegistration(next.packages, home, 'kit', dest)).packages,
  ).toEqual(next.packages)
})

it('serializes independent writers and releases the lock on failure', async () => {
  const home = await makeTempDir()
  const order: string[] = []
  const first = underSyncLock(home, async () => {
    order.push('one')
    const nested = underSyncLock(home, async () => {
      order.push('two')
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    order.push('release')
    return { nested }
  })
  await (
    await first
  ).nested
  expect(order).toEqual(['one', 'release', 'two'])
  await expect(
    underSyncLock(home, async () => {
      throw new Error('failed')
    }),
  ).rejects.toThrow('failed')
  await expect(underSyncLock(home, async () => 42)).resolves.toBe(42)
})

it('does not steal a pre-existing unknown lock', async () => {
  const home = await makeTempDir()
  const lock = join(home, '.agentweave-sync.lock')
  await writeFile(lock, 'user')
  await expect(underSyncLock(home, async () => true)).rejects.toThrow(
    '同步锁路径异常',
  )
  await rename(lock, join(home, 'preserved'))
})

it('falls back to in-place incremental sync when a watched subdirectory blocks directory rename', async () => {
  const home = await makeTempDir()
  const dir = join(home, 'plugin')
  const sub = join(dir, 'skills/hello')
  await mkdir(sub, { recursive: true })
  await writeFile(join(sub, 'SKILL.md'), 'v1')
  await writeFile(join(dir, 'obsolete.txt'), 'remove-me')

  const watcher = watch(sub, () => {})
  try {
    const written = await writeTreeFiles(dir, {
      files: {
        'skills/hello/SKILL.md': Buffer.from('v2'),
        'skills/hello/extra.md': Buffer.from('added'),
      },
      modes: {},
    })
    expect(written).toBe(2)
    expect(await readFile(join(sub, 'SKILL.md'), 'utf8')).toBe('v2')
    expect(await readFile(join(sub, 'extra.md'), 'utf8')).toBe('added')
    await expect(lstat(join(dir, 'obsolete.txt'))).rejects.toThrow()
  } finally {
    watcher.close()
  }
})

it('cleans verified Pi old packages and stale temp directories without touching active or foreign dirs', async () => {
  const home = await makeTempDir()
  const piRoot = join(home, '.pi/agent/agentweave-packages')
  const activeDir = join(piRoot, 'kit')
  const oldManagedDir = join(piRoot, 'kit-0123456789abcdef')
  const foreignLookalike = join(piRoot, 'kit-fedcba9876543210')
  const staleTemp = join(home, '.cursor/plugins/local/.agentweave-install-abc')

  await mkdir(activeDir, { recursive: true })
  await mkdir(oldManagedDir, { recursive: true })
  await mkdir(foreignLookalike, { recursive: true })
  await mkdir(staleTemp, { recursive: true })
  await writeFile(
    join(oldManagedDir, '.agentweave-package.json'),
    '{"id":"kit"}',
  )
  await writeFile(
    join(home, '.pi/agent/settings.json'),
    JSON.stringify({ packages: [activeDir] }),
  )

  const dryOut: string[] = []
  await runInstallerCli({
    home,
    argv: ['cleanup', '--all', '--dry-run', '--json'],
    log: (s) => dryOut.push(s),
  })
  const preview = JSON.parse(dryOut[0])
  expect(preview.items).toHaveLength(2)
  expect(preview.items.map((i: { path: string }) => i.path).sort()).toEqual(
    [oldManagedDir, staleTemp].sort(),
  )

  const applyOut: string[] = []
  await runInstallerCli({
    home,
    argv: ['cleanup', '--all', '-y', '--json'],
    log: (s) => applyOut.push(s),
  })
  const applied = JSON.parse(applyOut[0])
  expect(applied.cleanedCount).toBe(2)
  await expect(lstat(oldManagedDir)).rejects.toThrow()
  await expect(lstat(staleTemp)).rejects.toThrow()
  expect((await lstat(activeDir)).isDirectory()).toBe(true)
  expect((await lstat(foreignLookalike)).isDirectory()).toBe(true)
})

it('handles occupied empty dirs safely, preserves corrupted pending-cleanup.json, and enforces --yes with --json', async () => {
  const home = await makeTempDir()
  const pluginDir = join(home, '.gemini/config/plugins/demo')
  const oldSub = join(pluginDir, 'skills/removed')
  await mkdir(oldSub, { recursive: true })
  await writeFile(join(oldSub, 'SKILL.md'), 'old')
  await writeFile(join(pluginDir, 'keep.md'), 'v1')

  // Simulate file->dir and dir->file transitions and watched empty dir
  const watcher = watch(oldSub, () => {})
  let busyDirs: string[] | undefined
  try {
    const detailed = await writeTreeFilesDetailed(pluginDir, {
      files: { 'keep.md': Buffer.from('v2') },
      modes: {},
    })
    expect(detailed.written).toBe(1)
    busyDirs = detailed.busyEmptyDirs
  } finally {
    watcher.close()
  }

  // Record occupied empty dir (explicitly test even on platforms where rmdir succeeded while watched)
  const emptyDir = busyDirs?.[0] ?? oldSub
  await mkdir(emptyDir, { recursive: true })
  await recordPendingCleanup(home, [
    {
      targetId: 'antigravity',
      targetName: 'Antigravity',
      pluginName: 'demo',
      path: emptyDir,
      reason: 'occupied-empty-dir',
    },
  ])

  // --json without --yes must reject even when interactive=true
  await expect(
    runInstallerCli({
      home,
      argv: ['cleanup', '--all', '--json'],
      interactive: true,
      log: () => {},
    }),
  ).rejects.toThrow('--yes')

  // If a later upgrade re-populates the directory, cleanup must NOT delete it
  await writeFile(join(emptyDir, 'restored.md'), 'alive')
  const skippedInspect = await inspectPluginCleanup({ home })
  expect(skippedInspect.items.some((i) => i.path === emptyDir)).toBe(false)

  // Remove the restored file so it's truly empty again, then cleanup removes it
  await rename(join(emptyDir, 'restored.md'), join(pluginDir, 'restored.md'))
  const cleaned = await applyPluginCleanup({ home, dryRun: false })
  expect(cleaned.cleanedCount).toBe(1)
  await expect(lstat(emptyDir)).rejects.toThrow()

  // Corrupted pending-cleanup.json must be preserved and reported as warning
  const pendingFile = join(home, '.agentweave/installed/pending-cleanup.json')
  await mkdir(join(home, '.agentweave/installed'), { recursive: true })
  await writeFile(pendingFile, '{corrupted-json')
  const inspected = await applyPluginCleanup({ home, dryRun: false })
  expect(inspected.warnings?.some((w) => w.includes('损坏'))).toBe(true)
  expect(await readFile(pendingFile, 'utf8')).toBe('{corrupted-json')

  // Future-version pending-cleanup.json must be skipped safely without overwriting
  const futurePayload = JSON.stringify({
    version: 2,
    items: [
      {
        targetId: 'cursor',
        targetName: 'Cursor',
        pluginName: 'demo',
        path: join(home, '.cursor/plugins/local/demo-old'),
        reason: 'pending-record',
        recordedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  })
  await writeFile(pendingFile, futurePayload)
  const futureInspect = await inspectPluginCleanup({ home })
  expect(futureInspect.items).toEqual([])
  expect(
    futureInspect.warnings?.some(
      (w) => w.includes('v2') && w.includes('请升级 AgentWeave'),
    ),
  ).toBe(true)
  const futureApplied = await applyPluginCleanup({ home, dryRun: false })
  expect(futureApplied.cleanedCount).toBe(0)
  expect(await readFile(pendingFile, 'utf8')).toBe(futurePayload)
})

it('does not flag active Pi package when Windows path casing differs in settings.json', async () => {
  if (process.platform !== 'win32') return
  const home = await makeTempDir()
  const piRoot = join(home, '.pi/agent/agentweave-packages')
  const activeManaged = join(piRoot, 'kit-0123456789abcdef')
  await mkdir(activeManaged, { recursive: true })
  await writeFile(
    join(activeManaged, '.agentweave-package.json'),
    '{"id":"kit"}',
  )
  await writeFile(
    join(home, '.pi/agent/settings.json'),
    JSON.stringify({ packages: [activeManaged.toLowerCase()] }),
  )
  const preview = await inspectPluginCleanup({ home })
  expect(preview.items).toHaveLength(0)
})

it('cleans stale temp dirs under ~/.agentweave/tmp while protecting preserved rollback backups', async () => {
  const home = await makeTempDir()
  const tmpRoot = join(home, '.agentweave/tmp')
  const staleTemp = join(tmpRoot, '.agentweave-install-stale')
  const preservedBackupStage = join(tmpRoot, '.agentweave-install-recover')
  await mkdir(join(staleTemp, 'new'), { recursive: true })
  await writeFile(join(staleTemp, 'new/a.txt'), 'new')
  await mkdir(join(preservedBackupStage, 'backup'), { recursive: true })
  await writeFile(join(preservedBackupStage, 'backup/old.txt'), 'keep')

  const preview = await inspectPluginCleanup({ home })
  expect(preview.items.map((item) => item.path)).toEqual([staleTemp])

  const applied = await applyPluginCleanup({ home, dryRun: false })
  expect(applied.cleanedCount).toBe(1)
  await expect(lstat(staleTemp)).rejects.toThrow()
  expect(
    await readFile(join(preservedBackupStage, 'backup/old.txt'), 'utf8'),
  ).toBe('keep')
})

it('cleans empty AgentWeave marketplace cache dirs under Codex without touching active or foreign dirs', async () => {
  const home = await makeTempDir()
  const codexCache = join(home, '.codex/plugins/cache')
  const emptyOldInstallerDir = join(
    codexCache,
    'agentweave-loci-75ff3790d770f656',
  )
  const emptyOldCliDir = join(
    codexCache,
    'agentweave-loci-178d36bd82f5dcbfebd6b9bb',
  )
  const activeNonEmptyDir = join(
    codexCache,
    'agentweave-agentweave-d8466b79610b7048',
  )
  const foreignEmptyDir = join(codexCache, 'openai-bundled')

  await mkdir(emptyOldInstallerDir, { recursive: true })
  await mkdir(emptyOldCliDir, { recursive: true })
  await mkdir(join(activeNonEmptyDir, 'agentweave/1.0.0'), { recursive: true })
  await mkdir(foreignEmptyDir, { recursive: true })

  const preview = await inspectPluginCleanup({
    home,
    targetIds: ['codex'],
    plugins: ['loci'],
  })
  expect(preview.items.map((item) => item.path).sort()).toEqual(
    [emptyOldCliDir, emptyOldInstallerDir].sort(),
  )
  expect(preview.items.every((i) => i.reason === 'occupied-empty-dir')).toBe(
    true,
  )

  const applied = await applyPluginCleanup({
    home,
    targetIds: ['codex'],
    dryRun: false,
  })
  expect(applied.cleanedCount).toBe(2)
  await expect(lstat(emptyOldInstallerDir)).rejects.toThrow()
  await expect(lstat(emptyOldCliDir)).rejects.toThrow()
  expect((await lstat(activeNonEmptyDir)).isDirectory()).toBe(true)
  expect((await lstat(foreignEmptyDir)).isDirectory()).toBe(true)
})
