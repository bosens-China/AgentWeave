import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
import type { Resource, SyncRequest } from '@agentweave/protocol'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { writeTree } from '../adapters/files.js'
import { convertPlugin } from '../adapters/plugin/plugin-convert.js'
import {
  openComponentLedger,
  type ComponentRecord,
} from '../adapters/sync/ledger/component-ledger.js'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

let home: string
let service: ReturnType<typeof createService>

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-ledger-sync-'))
  await installFixtureAgents(home, 'cursor', 'pi', 'antigravity')
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  service = createService({ home, root: join(home, 'store') })
})

afterEach(async () => rm(home, { recursive: true, force: true }))

async function sync(request: SyncRequest) {
  const preview = await service.run('preview-sync', request)
  await service.run('apply-sync', { ...request, revision: preview.revision })
  return preview
}

async function save(resource: Resource) {
  const overview = await service.run('overview', { checkDrift: false })
  const revision = overview.resourceRevisions[`plugin:${resource.id}`]
  await service.run('save-resource', {
    resource,
    ...(revision && { revision, replace: true }),
  })
}

function makePlugin(
  files: Record<string, string>,
  name = 'kit',
  modes: Record<string, number> = {},
) {
  return pluginFromFiles(
    { 'plugin.json': encodeJson({ name }), ...files },
    modes,
    'portable',
    true,
  )!
}

it('overwrites differing user plugins deterministically without storing base64 backups and never implicitly deletes on removal from central', async () => {
  const cursorPluginDir = join(home, '.cursor/plugins/local/kit')
  const binDir = join(cursorPluginDir, 'skills/audit/scripts')
  await mkdir(join(cursorPluginDir, '.cursor-plugin'), { recursive: true })
  await mkdir(binDir, { recursive: true })
  const binaryPayload = Buffer.alloc(64 * 1024, 0xab)
  await writeFile(
    join(cursorPluginDir, '.cursor-plugin/plugin.json'),
    '{"name":"kit","description":"orig-cursor"}',
  )
  await writeFile(
    join(cursorPluginDir, 'skills/audit/SKILL.md'),
    '---\nname: audit\ndescription: Audit binary skill\n---\nOriginal audit',
  )
  await writeFile(join(binDir, 'audit-bin'), binaryPayload)

  const centralPlugin = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Central hello\n---\nCentral v1',
    ),
  })
  await save(centralPlugin)

  const scope: SyncRequest = { targetId: 'cursor', kinds: ['plugin'] }
  const preview = await sync(scope)
  expect(preview.choices).toBeUndefined()
  expect(preview.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:kit', action: 'overwrite' }),
  )

  const ledgerPath = join(home, '.agentweave/distribution/cursor.json')
  const rawLedger = await readFile(ledgerPath, 'utf8')
  expect(Buffer.byteLength(rawLedger, 'utf8')).toBeLessThan(1024)
  const parsed = JSON.parse(rawLedger) as Record<
    string,
    ComponentRecord & { backup?: unknown; nativeMcp?: unknown }
  >
  expect(parsed['plugin:kit']).toMatchObject({
    origin: 'created',
    path: cursorPluginDir,
  })
  expect(parsed['plugin:kit'].backup).toBeUndefined()
  expect(parsed['plugin:kit'].nativeMcp).toBeUndefined()

  // Deleting plugin from central repo does NOT implicitly delete on sync; reports untracked instead
  await service.run('delete-resource', { key: 'plugin:kit' })
  const afterDelete = await service.run('preview-sync', scope)
  expect(afterDelete.changes).toEqual([])
  expect(afterDelete.untracked).toContainEqual(
    expect.objectContaining({
      kind: 'plugin',
      key: 'plugin:kit',
      reason: 'not-in-store',
    }),
  )
  expect(
    await readFile(join(cursorPluginDir, 'skills/hello/SKILL.md'), 'utf8'),
  ).toContain('Central v1')
})

it('automatically strips legacy bloated base64 backup fields from ledgers on open and next sync', async () => {
  await save(
    makePlugin({
      'skills/hello/SKILL.md': b64(
        '---\nname: hello\ndescription: Hello\n---\nCentral v1',
      ),
    }),
  )
  const scope: SyncRequest = { targetId: 'cursor', kinds: ['plugin'] }
  await sync(scope)

  const ledgerPath = join(home, '.agentweave/distribution/cursor.json')
  const ledgerObj = JSON.parse(await readFile(ledgerPath, 'utf8')) as Record<
    string,
    Record<string, unknown>
  >
  const bigBlob = Buffer.alloc(128 * 1024, 0xcd).toString('base64')
  ledgerObj['plugin:kit'] = {
    ...ledgerObj['plugin:kit'],
    origin: 'replaced',
    backup: {
      kind: 'plugin',
      id: 'kit',
      name: 'kit',
      files: { 'blob.bin': bigBlob },
    },
    nativeMcp: { legacy: true },
  }
  const bloatedText = JSON.stringify(ledgerObj)
  await writeFile(ledgerPath, bloatedText)
  expect(Buffer.byteLength(bloatedText, 'utf8')).toBeGreaterThan(100_000)

  const opened = await openComponentLedger(home, 'cursor')
  const cleanedRecord = opened.records.get('plugin:kit') as Record<
    string,
    unknown
  >
  expect(cleanedRecord.backup).toBeUndefined()
  expect(cleanedRecord.nativeMcp).toBeUndefined()
  expect(cleanedRecord.origin).toBe('created')
  expect(opened.operation()).toBeDefined()

  const nextPreview = await sync(scope)
  expect(nextPreview.tracking).toBe(true)

  const slimmedText = await readFile(ledgerPath, 'utf8')
  expect(Buffer.byteLength(slimmedText, 'utf8')).toBeLessThan(1024)
  expect(slimmedText).not.toContain('backup')
  expect(slimmedText).not.toContain('nativeMcp')

  // Subsequent sync is a clean no-op
  const steady = await service.run('preview-sync', scope)
  expect(steady.changes).toEqual([])
  expect(steady.tracking).toBeUndefined()
})

it('overwrites Pi installer-managed packages deterministically without blocking and preserves untracked on central delete', async () => {
  const v1 = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Hello v1\n---\nBody v1',
    ),
  })
  const v2 = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Hello v2\n---\nBody v2',
    ),
  })
  await save(v1)

  const piScope: SyncRequest = {
    targetId: 'pi',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  }
  await sync(piScope)

  const settingsPath = join(home, '.pi/agent/settings.json')
  const oldManagedDir: string = JSON.parse(await readFile(settingsPath, 'utf8'))
    .packages[0]
  const compiledPkgJson = await readFile(
    join(oldManagedDir, 'package.json'),
    'utf8',
  )
  await rm(oldManagedDir, { recursive: true, force: true })
  const installerDir = join(home, '.pi/agent/agentweave-packages/kit')
  await mkdir(join(installerDir, 'skills/hello'), { recursive: true })
  await writeFile(join(installerDir, 'package.json'), compiledPkgJson)
  await writeFile(
    join(installerDir, 'skills/hello/SKILL.md'),
    '---\nname: hello\ndescription: Hello v2\n---\nBody v2',
  )
  await writeFile(
    join(installerDir, '.agentweave-package.json'),
    JSON.stringify({ id: 'kit', name: 'kit', managedBy: 'installer' }),
  )
  await writeFile(settingsPath, JSON.stringify({ packages: [installerDir] }))

  // Central has v1 while Pi installer has v2 -> deterministic overwrite (NOT blocked!)
  const diffPreview = await service.run('preview-sync', piScope)
  expect(diffPreview.choices).toBeUndefined()
  expect(diffPreview.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:kit', action: 'overwrite' }),
  )

  // Central updates to v2 -> aligns cleanly
  await save(v2)
  const alignedPreview = await service.run('preview-sync', piScope)
  expect(alignedPreview.changes).toEqual([])
  expect(alignedPreview.deliveries?.[0]).toMatchObject({
    key: 'plugin:kit',
    method: 'package',
    status: 'synced',
  })

  // Delete from central -> reconcile sync preserves installer package and reports untracked
  await service.run('delete-resource', { key: 'plugin:kit' })
  const reconcilePreview = await service.run('preview-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
  })
  expect(reconcilePreview.changes).toEqual([])
  expect(reconcilePreview.untracked).toContainEqual(
    expect.objectContaining({ kind: 'plugin', key: 'plugin:kit' }),
  )
  expect((await lstat(installerDir)).isDirectory()).toBe(true)
})

it('overwrites locally edited Cursor and Codex plugins cleanly without blocking', async () => {
  await installFixtureAgents(home, 'codex')
  const v1 = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Hello v1\n---\nBody v1',
    ),
  })
  const v2 = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Hello v2\n---\nBody v2',
    ),
  })
  await save(v1)
  const scope: SyncRequest = {
    targetId: 'cursor',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  }
  await sync(scope)

  const skillFile = join(
    home,
    '.cursor/plugins/local/kit/skills/hello/SKILL.md',
  )
  await writeFile(
    skillFile,
    '---\nname: hello\ndescription: Locally edited\n---\nBody local',
  )

  // Central v1 overwrites locally edited Cursor plugin directly
  const overwritePreview = await sync(scope)
  expect(overwritePreview.choices).toBeUndefined()
  expect(overwritePreview.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:kit', action: 'overwrite' }),
  )
  expect(await readFile(skillFile, 'utf8')).toContain('Body v1')

  // Codex external market plugin differing from central is also planned for direct overwrite
  const externalCache = join(
    home,
    '.codex/plugins/cache/agentweave-kit/kit/1.0.0',
  )
  const codexStub = {
    id: 'codex',
    name: 'Codex',
    plugin: { kind: 'codex' as const },
  }
  await mkdir(join(home, '.codex'), { recursive: true })
  await writeTree(externalCache, convertPlugin(v2, codexStub, []).files)
  await writeFile(
    join(home, '.codex/config.toml'),
    '[plugins."kit@agentweave-kit"]\nenabled = true\n',
  )
  const codexPreview = await service.run('preview-sync', {
    targetId: 'codex',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  })
  expect(codexPreview.choices).toBeUndefined()
  expect(codexPreview.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:kit', action: 'overwrite' }),
  )
})

it('cleans retiring ledger entries on selective delete and prunes orphan plugin records on full sync', async () => {
  const kit = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Hello\n---\nBody v1',
    ),
  })
  await save(kit)
  const cursorScope: SyncRequest = {
    targetId: 'cursor',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  }
  await sync(cursorScope)

  const cursorLedgerPath = join(home, '.agentweave/distribution/cursor.json')
  const cursorPluginDir = join(home, '.cursor/plugins/local/kit')

  await rm(cursorPluginDir, { recursive: true, force: true })
  await service.run('delete-resource', { key: 'plugin:kit' })
  const selectiveDeletePreview = await sync(cursorScope)
  expect(selectiveDeletePreview.changes).toEqual([])
  expect(selectiveDeletePreview.tracking).toBe(true)
  expect(
    (
      JSON.parse(await readFile(cursorLedgerPath, 'utf8')) as Record<
        string,
        ComponentRecord
      >
    )['plugin:kit'],
  ).toBeUndefined()

  const stillExistingDir = join(home, 'existing-external-dir')
  await mkdir(stillExistingDir, { recursive: true })
  const piLedgerPath = join(home, '.agentweave/distribution/pi.json')
  const orphanSeed: Record<string, ComponentRecord> = {
    'plugin:ghost': {
      owners: ['ghost'],
      path: join(home, 'nonexistent-ghost-dir'),
      hash: 'ghost-hash',
      origin: 'created',
    },
    'plugin:still-there': {
      owners: ['still-there'],
      path: stillExistingDir,
      hash: 'still-there-hash',
      origin: 'created',
    },
    'skill:keep-skill': {
      owners: ['other'],
      path: join(home, 'nonexistent-skill-dir'),
      hash: 'skill-hash',
      origin: 'created',
    },
  }
  await writeFile(cursorLedgerPath, JSON.stringify(orphanSeed))
  await writeFile(piLedgerPath, JSON.stringify(orphanSeed))

  await sync({ targetId: 'cursor', kinds: ['plugin'], keys: ['plugin:kit'] })
  expect(
    (
      JSON.parse(await readFile(cursorLedgerPath, 'utf8')) as Record<
        string,
        ComponentRecord
      >
    )['plugin:ghost'],
  ).toBeDefined()

  const fullCursorPreview = await sync({
    targetId: 'cursor',
    kinds: ['plugin'],
  })
  expect(fullCursorPreview.tracking).toBe(true)
  const cursorAfterFull = JSON.parse(
    await readFile(cursorLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(cursorAfterFull['plugin:ghost']).toBeUndefined()
  expect(cursorAfterFull['plugin:still-there']).toBeDefined()
  expect(cursorAfterFull['skill:keep-skill']).toBeDefined()

  const fullPiPreview = await sync({ targetId: 'pi', kinds: ['plugin'] })
  expect(fullPiPreview.tracking).toBe(true)
  const piAfterFull = JSON.parse(
    await readFile(piLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(piAfterFull['plugin:ghost']).toBeUndefined()
  expect(piAfterFull['plugin:still-there']).toBeDefined()
  expect(piAfterFull['skill:keep-skill']).toBeDefined()
})
