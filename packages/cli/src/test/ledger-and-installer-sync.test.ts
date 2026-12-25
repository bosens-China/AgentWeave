import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
import type { Resource, SyncRequest } from '@agentweave/protocol'
import {
  chmod,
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
  compactBackupResource,
  openComponentLedger,
  restoreBackupResource,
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

it('deduplicates backup.components files/modes on replace and restores binary skills intact', async () => {
  const cursorPluginDir = join(home, '.cursor/plugins/local/kit')
  const binDir = join(cursorPluginDir, 'skills/audit/scripts')
  await mkdir(join(cursorPluginDir, '.cursor-plugin'), { recursive: true })
  await mkdir(binDir, { recursive: true })
  const binaryPayload = Buffer.alloc(64 * 1024, 0xab)
  const originalManifest = '{"name":"kit","description":"orig-cursor"}'
  const originalSkill =
    '---\nname: audit\ndescription: Audit binary skill\n---\nOriginal audit'
  await writeFile(
    join(cursorPluginDir, '.cursor-plugin/plugin.json'),
    originalManifest,
  )
  await writeFile(join(cursorPluginDir, 'skills/audit/SKILL.md'), originalSkill)
  const binPath = join(binDir, 'audit-bin')
  await writeFile(binPath, binaryPayload)
  if (process.platform !== 'win32') await chmod(binPath, 0o755)

  const centralPlugin = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Central hello\n---\nCentral v1',
    ),
  })
  await save(centralPlugin)

  const scope: SyncRequest = { targetId: 'cursor', kinds: ['plugin'] }
  await sync({ ...scope, preferComponents: ['plugin:kit'] })

  const ledgerPath = join(home, '.agentweave/distribution/cursor.json')
  const rawLedger = await readFile(ledgerPath, 'utf8')
  const parsed = JSON.parse(rawLedger) as Record<string, ComponentRecord>
  const record = parsed['plugin:kit']
  expect(record?.origin).toBe('replaced')
  expect(record?.backup?.files?.['skills/audit/scripts/audit-bin']).toBe(
    binaryPayload.toString('base64'),
  )
  // Components inside backup must NOT duplicate base64 files or modes
  for (const comp of record?.backup?.components ?? []) {
    expect(comp.files).toBeUndefined()
    expect(comp.modes).toBeUndefined()
  }
  // Full base64 payload should appear only once in the serialized ledger JSON
  const fullB64 = binaryPayload.toString('base64')
  expect(rawLedger.split(fullB64).length - 1).toBe(1)

  // Hydrating backup reconstructs component files/modes from backup.files
  const hydrated = restoreBackupResource(record.backup!, {
    kind: 'cursor',
    root: join(home, '.cursor/plugins/local'),
  })
  const restoredSkillComp = hydrated.components?.find(
    (c) => c.kind === 'skill' && c.id === 'audit',
  )
  expect(restoredSkillComp?.files?.['scripts/audit-bin']).toBe(
    binaryPayload.toString('base64'),
  )

  // Deleting plugin from central repo restores the original pre-replace plugin intact
  await service.run('delete-resource', { key: 'plugin:kit' })
  await sync(scope)

  expect(
    await readFile(join(cursorPluginDir, '.cursor-plugin/plugin.json'), 'utf8'),
  ).toBe(originalManifest)
  expect(
    await readFile(join(cursorPluginDir, 'skills/audit/SKILL.md'), 'utf8'),
  ).toBe(originalSkill)
  expect((await readFile(binPath)).equals(binaryPayload)).toBe(true)
  if (process.platform !== 'win32') {
    expect((await lstat(binPath)).mode & 0o111).not.toBe(0)
  }
})

it('automatically slims legacy bloated ledgers with duplicated backup.components files on next write-back', async () => {
  const cursorPluginDir = join(home, '.cursor/plugins/local/kit')
  await mkdir(join(cursorPluginDir, '.cursor-plugin'), { recursive: true })
  await mkdir(join(cursorPluginDir, 'skills/audit/scripts'), {
    recursive: true,
  })
  const binaryPayload = Buffer.alloc(48 * 1024, 0xcd)
  await writeFile(
    join(cursorPluginDir, '.cursor-plugin/plugin.json'),
    '{"name":"kit","description":"legacy-orig"}',
  )
  await writeFile(
    join(cursorPluginDir, 'skills/audit/SKILL.md'),
    '---\nname: audit\ndescription: Audit\n---\nLegacy orig',
  )
  await writeFile(
    join(cursorPluginDir, 'skills/audit/scripts/tool'),
    binaryPayload,
  )

  await save(
    makePlugin({
      'skills/hello/SKILL.md': b64(
        '---\nname: hello\ndescription: Hello\n---\nCentral v1',
      ),
    }),
  )
  const scope: SyncRequest = { targetId: 'cursor', kinds: ['plugin'] }
  await sync({ ...scope, preferComponents: ['plugin:kit'] })

  // Inject legacy duplicate base64 files/modes into backup.components
  const ledgerPath = join(home, '.agentweave/distribution/cursor.json')
  const ledgerObj = JSON.parse(await readFile(ledgerPath, 'utf8')) as Record<
    string,
    ComponentRecord
  >
  const backup = ledgerObj['plugin:kit'].backup!
  const b64Bin = binaryPayload.toString('base64')
  backup.components = [
    {
      kind: 'skill',
      id: 'audit',
      name: 'audit',
      files: {
        'SKILL.md': backup.files!['skills/audit/SKILL.md'],
        'scripts/tool': b64Bin,
      },
      modes: { 'scripts/tool': 0o755 },
    },
  ]
  const bloatedText = JSON.stringify(ledgerObj)
  await writeFile(ledgerPath, bloatedText)
  const bloatedSize = Buffer.byteLength(bloatedText, 'utf8')

  // Opening the bloated ledger detects the compaction diff and writes back a slimmed file on sync
  const opened = await openComponentLedger(home, 'cursor')
  expect(
    opened.records.get('plugin:kit')?.backup?.components?.[0].files,
  ).toBeUndefined()
  expect(opened.operation()).toBeDefined()

  const nextPreview = await sync(scope)
  expect(nextPreview.tracking).toBe(true)

  const slimmedText = await readFile(ledgerPath, 'utf8')
  const slimmedSize = Buffer.byteLength(slimmedText, 'utf8')
  expect(slimmedSize).toBeLessThan(bloatedSize * 0.65)
  const slimmedObj = JSON.parse(slimmedText) as Record<string, ComponentRecord>
  expect(slimmedObj['plugin:kit'].backup?.components?.[0].files).toBeUndefined()
  expect(slimmedObj['plugin:kit'].backup?.components?.[0].modes).toBeUndefined()

  // Subsequent sync is a clean no-op (no unnecessary write-back)
  const steady = await service.run('preview-sync', scope)
  expect(steady.changes).toEqual([])
  expect(steady.tracking).toBeUndefined()

  // Restore still works 100% after slimming
  await service.run('delete-resource', { key: 'plugin:kit' })
  await sync(scope)
  expect(
    (await readFile(join(cursorPluginDir, 'skills/audit/scripts/tool'))).equals(
      binaryPayload,
    ),
  ).toBe(true)

  // Direct unit check on compactBackupResource idempotency
  const once = compactBackupResource(backup)
  expect(compactBackupResource(once)).toBe(once)
})

it('handles Pi ghost ledger path when superseded by a standalone installer package', async () => {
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
  const piLedgerPath = join(home, '.agentweave/distribution/pi.json')
  const ledgerBefore = JSON.parse(
    await readFile(piLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(ledgerBefore['plugin:kit'].path).toBe(oldManagedDir)

  // Simulate standalone installer replacing the Pi package at agentweave-packages/kit
  // while deleting oldManagedDir (leaving a ghost path in distribution/pi.json)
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

  // Case 1: Central repo still has v1 while Pi installer has v2
  // -> Does not fail on ghost path; recognizes installer takeover with explicit choice and preserves v2
  const diffPreview = await service.run('preview-sync', piScope)
  expect(diffPreview.choices).toContain('plugin:kit')
  expect(diffPreview.changes).toEqual([])
  expect(diffPreview.warnings.join('\n')).toContain('独立安装器接管')

  // Case 2: Central repo updates to v2 (matching Pi installer package)
  // -> Cleanly aligns and reports synced (NOT error), and apply-sync heals ledger to real installerDir
  await save(v2)
  const alignedPreview = await service.run('preview-sync', piScope)
  expect(alignedPreview.changes).toEqual([])
  expect(alignedPreview.choices).toBeUndefined()
  expect(alignedPreview.deliveries?.[0]).toMatchObject({
    key: 'plugin:kit',
    method: 'package',
    status: 'synced',
  })

  await service.run('apply-sync', {
    ...piScope,
    revision: alignedPreview.revision,
  })
  const healedLedger = JSON.parse(
    await readFile(piLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(healedLedger['plugin:kit'].path).toBe(installerDir)
  expect(healedLedger['plugin:kit'].origin).toBe('reused')

  // Case 3: Ghost path again when plugin is removed from central repo -> full reconcile sync preserves installer package cleanly
  await writeFile(piLedgerPath, JSON.stringify(ledgerBefore))
  await service.run('delete-resource', { key: 'plugin:kit' })
  const reconcilePreview = await service.run('preview-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
  })
  expect(reconcilePreview.changes).toEqual([])
  expect(reconcilePreview.choices).toBeUndefined()
  await service.run('apply-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
    revision: reconcilePreview.revision,
  })
  expect((await lstat(installerDir)).isDirectory()).toBe(true)
  const cleanedLedger = JSON.parse(
    await readFile(piLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(cleanedLedger['plugin:kit']).toBeUndefined()
})

it('heals stale ledger hash on Cursor when central repo catches up to standalone installer update', async () => {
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
  const v3 = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: Hello v3\n---\nBody v3',
    ),
  })
  await save(v1)
  const scope: SyncRequest = {
    targetId: 'cursor',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  }
  await sync(scope)

  // Simulate older standalone installer upgrading Cursor plugin to v2 without updating cursor.json
  const skillFile = join(
    home,
    '.cursor/plugins/local/kit/skills/hello/SKILL.md',
  )
  await writeFile(
    skillFile,
    '---\nname: hello\ndescription: Hello v2\n---\nBody v2',
  )

  // Central catches up to v2 -> aligned & sync heals stale hash in cursor.json
  await save(v2)
  const aligned = await sync(scope)
  expect(aligned.changes).toEqual([])
  expect(aligned.tracking).toBe(true)

  // Next central upgrade to v3 proceeds cleanly as a managed overwrite once hash is healed
  await save(v3)
  const upgradePreview = await service.run('preview-sync', scope)
  expect(upgradePreview.choices).toBeUndefined()
  expect(upgradePreview.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:kit', action: 'overwrite' }),
  )
})

it('preserves origin and backup for managed 24-hex Codex market after local edit and skips unselected plugins in selective sync', async () => {
  await installFixtureAgents(home, 'codex')
  const managedMarket = 'agentweave-kit-0123456789abcdef01234567'
  const oldDeletedCache = join(
    home,
    '.codex/plugins/cache/agentweave-kit-fedcba9876543210fedcba98/kit/1.0.0',
  )
  const currentCache = join(
    home,
    `.codex/plugins/cache/${managedMarket}/kit/1.0.0`,
  )
  const editedSkill =
    '---\nname: hello\ndescription: Locally edited\n---\nEdited on Codex'
  const editedCentral = makePlugin({
    'skills/hello/SKILL.md': b64(editedSkill),
  })
  const codexStub = {
    id: 'codex',
    name: 'Codex',
    plugin: { kind: 'codex' as const },
  }
  await mkdir(join(home, '.codex'), { recursive: true })
  await writeTree(
    currentCache,
    convertPlugin(editedCentral, codexStub, []).files,
  )
  await writeFile(
    join(home, '.codex/config.toml'),
    `[plugins."kit@${managedMarket}"]\nenabled = true\n`,
  )

  const originalBackup: Resource = {
    kind: 'plugin',
    id: 'kit',
    name: 'kit',
    files: {
      '.codex-plugin/plugin.json': encodeJson({ name: 'kit' }),
      'skills/orig/SKILL.md': b64(
        '---\nname: orig\ndescription: Original\n---\nPre-replace user plugin',
      ),
    },
  }
  const codexLedgerPath = join(home, '.agentweave/distribution/codex.json')
  await mkdir(join(home, '.agentweave/distribution'), { recursive: true })
  const seededLedger: Record<string, ComponentRecord> = {
    'plugin:kit': {
      owners: ['kit'],
      path: oldDeletedCache,
      hash: 'hash-before-local-edit',
      origin: 'replaced',
      backup: originalBackup,
    },
  }
  await writeFile(codexLedgerPath, JSON.stringify(seededLedger))

  // Case 1: Central has different content -> treated as normal local edit (NOT external ghost takeover)
  await save(
    makePlugin({
      'skills/hello/SKILL.md': b64(
        '---\nname: hello\ndescription: Central v1\n---\nCentral v1',
      ),
    }),
  )
  const diffPreview = await service.run('preview-sync', {
    targetId: 'codex',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  })
  expect(diffPreview.choices).toContain('plugin:kit')
  expect(diffPreview.warnings.join('\n')).toContain('已在平台上变更')
  expect(diffPreview.warnings.join('\n')).not.toContain('已在外部更换安装路径')

  // Case 2: Central catches up to edited content -> aligns and preserves origin + backup
  await save(editedCentral)
  const alignedPreview = await sync({
    targetId: 'codex',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  })
  expect(alignedPreview.changes).toEqual([])
  expect(alignedPreview.choices).toBeUndefined()
  const alignedLedger = JSON.parse(
    await readFile(codexLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(alignedLedger['plugin:kit'].origin).toBe('replaced')
  expect(
    alignedLedger['plugin:kit'].backup?.files?.['skills/orig/SKILL.md'],
  ).toBe(originalBackup.files!['skills/orig/SKILL.md'])
  expect(alignedLedger['plugin:kit'].path).toBe(currentCache)

  // Case 3: External non-24-hex market with deleted old path IS detected as external ghost takeover,
  // EXCEPT when running selective sync for an unrelated plugin.
  const externalCache = join(
    home,
    '.codex/plugins/cache/agentweave-kit/kit/1.0.0',
  )
  const externalCentral = makePlugin({
    'skills/hello/SKILL.md': b64(
      '---\nname: hello\ndescription: External\n---\nFrom standalone installer',
    ),
  })
  await writeTree(
    externalCache,
    convertPlugin(externalCentral, codexStub, []).files,
  )
  const otherCache = join(
    home,
    '.codex/plugins/cache/agentweave-other-111122223333444455556666/other/1.0.0',
  )
  const pingSkill = '---\nname: ping\ndescription: Ping\n---\nPong'
  const otherCentral = makePlugin(
    { 'skills/ping/SKILL.md': b64(pingSkill) },
    'other',
  )
  await writeTree(otherCache, convertPlugin(otherCentral, codexStub, []).files)
  await writeFile(
    join(home, '.codex/config.toml'),
    [
      '[plugins."kit@agentweave-kit"]',
      'enabled = true',
      '[plugins."other@agentweave-other-111122223333444455556666"]',
      'enabled = true',
    ].join('\n') + '\n',
  )
  await save(otherCentral)
  await writeFile(codexLedgerPath, JSON.stringify(seededLedger))

  // Selective sync for plugin:other must NOT delete plugin:kit's ledger entry
  const selectiveOtherPreview = await sync({
    targetId: 'codex',
    kinds: ['plugin'],
    keys: ['plugin:other'],
  })
  expect(selectiveOtherPreview.changes).toEqual([])
  const afterSelectiveOther = JSON.parse(
    await readFile(codexLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(afterSelectiveOther['plugin:kit']).toEqual(seededLedger['plugin:kit'])

  // Direct sync for plugin:kit detects the external market takeover cleanly
  const externalPreview = await service.run('preview-sync', {
    targetId: 'codex',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  })
  expect(externalPreview.choices).toContain('plugin:kit')
  expect(externalPreview.warnings.join('\n')).toContain(
    '已在外部更换安装路径并安装不同版本',
  )
})

it('cleans retiring ledger entries for externally deleted plugins on selective delete and prunes orphan records on full sync', async () => {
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
  expect(
    (
      JSON.parse(await readFile(cursorLedgerPath, 'utf8')) as Record<
        string,
        ComponentRecord
      >
    )['plugin:kit'],
  ).toBeDefined()

  // Part 1: Externally remove plugin from disk + delete from central repo -> selective delete cleans ledger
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

  // Part 2: Full reconcile sync cleans orphan plugin:* ledger entries whose path is missing on disk
  // while preserving records whose path still exists, non-plugin records, and skipping cleanup during selective sync
  const stillExistingDir = join(home, 'existing-external-dir')
  await mkdir(stillExistingDir, { recursive: true })
  const piLedgerPath = join(home, '.agentweave/distribution/pi.json')
  const orphanSeed: Record<string, ComponentRecord> = {
    'plugin:ghost': {
      owners: ['ghost'],
      path: join(home, 'nonexistent-ghost-dir'),
      hash: 'ghost-hash',
      origin: 'replaced',
      backup: {
        kind: 'plugin',
        id: 'ghost',
        name: 'ghost',
        files: { 'plugin.json': encodeJson({ name: 'ghost' }) },
      },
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

  // Selective sync must NOT prune unrelated orphan plugin:ghost
  await sync({
    targetId: 'cursor',
    kinds: ['plugin'],
    keys: ['plugin:kit'],
  })
  expect(
    (
      JSON.parse(await readFile(cursorLedgerPath, 'utf8')) as Record<
        string,
        ComponentRecord
      >
    )['plugin:ghost'],
  ).toBeDefined()

  // Full reconcile sync on Cursor & Pi prunes plugin:ghost but keeps plugin:still-there & skill:keep-skill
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

  const fullPiPreview = await sync({
    targetId: 'pi',
    kinds: ['plugin'],
  })
  expect(fullPiPreview.tracking).toBe(true)
  const piAfterFull = JSON.parse(
    await readFile(piLedgerPath, 'utf8'),
  ) as Record<string, ComponentRecord>
  expect(piAfterFull['plugin:ghost']).toBeUndefined()
  expect(piAfterFull['plugin:still-there']).toBeDefined()
  expect(piAfterFull['skill:keep-skill']).toBeDefined()
})
