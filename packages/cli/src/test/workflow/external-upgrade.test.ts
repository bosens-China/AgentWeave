import { watch } from 'node:fs'
import { lstat, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { applyFileOperations, pathState } from '../../adapters/files.js'
import { pluginFromFiles } from '../../central/plugin/plugin.js'
import { fixture } from './workflow-fixture.js'

it('requires an explicit choice before replacing a plugin updated outside the repository', async () => {
  const { home, service } = await fixture()
  const plugin = pluginFromFiles({
    '.cursor-plugin/plugin.json': Buffer.from(
      '{"name":"kit","version":"0.4.0"}',
    ).toString('base64'),
    'skills/hello/SKILL.md': Buffer.from(
      '---\nname: hello\ndescription: Hello\n---\nHello',
    ).toString('base64'),
  })!
  await service.run('save-resource', { resource: plugin })
  const options = {
    targetId: 'cursor',
    kinds: ['plugin' as const],
    keys: ['plugin:kit'],
  }
  const plan = await service.run('preview-sync', options)
  await service.run('apply-sync', { ...options, revision: plan.revision })
  const file = join(
    home,
    '.cursor/plugins/local/kit/.cursor-plugin/plugin.json',
  )
  await writeFile(file, '{"name":"kit","version":"0.5.0"}')
  const protect = await service.run('preview-sync', options)
  expect(protect.choices).toContain('plugin:kit')
  expect(protect.changes.some((c) => c.key === 'plugin:kit')).toBe(false)
  await service.run('apply-sync', { ...options, revision: protect.revision })
  expect(JSON.parse(await readFile(file, 'utf8')).version).toBe('0.5.0')
  const forced = await service.run('preview-sync', {
    ...options,
    preferComponents: ['plugin:kit'],
  })
  expect(forced.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:kit', action: 'overwrite' }),
  )
})

it('protects instruction blocks for linked and broken plugin entries', async () => {
  const { home, service } = await fixture()
  const base = join(home, '.gemini/config/plugins')
  const real = join(home, 'external')
  await mkdir(base, { recursive: true })
  await mkdir(real)
  await symlink(real, join(base, 'kit'), 'junction')
  const path = join(home, '.gemini/GEMINI.md')
  await writeFile(
    path,
    '<!-- agentweave:kit:start -->\nKeep\n<!-- agentweave:kit:end -->\n',
  )
  for (const broken of [false, true]) {
    if (broken) await rename(real, real + '-changed')
    const result = await service.run('inspect-target-instructions', {
      targetIds: ['antigravity'],
    })
    expect(result.files.flatMap((f) => f.pluginBlocks)).toContainEqual(
      expect.objectContaining({ pluginName: 'kit', status: 'unverified' }),
    )
    await expect(
      service.run('apply-clean-instruction-blocks', {
        items: [{ targetId: 'antigravity', path, blockId: 'agentweave:kit' }],
      }),
    ).rejects.toThrow('未核验')
    expect(await readFile(path, 'utf8')).toContain('Keep')
  }
})

it('previews and cleans verified plugin residuals through service actions', async () => {
  const { home, service } = await fixture()
  const oldPi = join(home, '.pi/agent/agentweave-packages/kit-0123456789abcdef')
  await mkdir(oldPi, { recursive: true })
  await writeFile(join(oldPi, '.agentweave-package.json'), '{"id":"kit"}')
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  await writeFile(
    join(home, '.pi/agent/settings.json'),
    JSON.stringify({ packages: [] }),
  )

  const preview = await service.run('inspect-plugin-cleanup', {})
  expect(preview.items).toHaveLength(1)
  expect(preview.items[0]).toMatchObject({
    targetId: 'pi',
    pluginName: 'kit',
    reason: 'pi-old-package',
  })

  const applied = await service.run('apply-plugin-cleanup', { dryRun: false })
  expect(applied.cleanedCount).toBe(1)
  await expect(lstat(oldPi)).rejects.toThrow()
})

it('falls back to in-place sync in management CLI when a watched dir blocks rename and rolls back on later stage failure', async () => {
  const { home, service } = await fixture()
  const v1 = pluginFromFiles({
    '.cursor-plugin/plugin.json': Buffer.from(
      '{"name":"kit","version":"0.4.0"}',
    ).toString('base64'),
    'skills/hello/SKILL.md': Buffer.from(
      '---\nname: hello\ndescription: Hello\n---\nv1',
    ).toString('base64'),
  })!
  await service.run('save-resource', { resource: v1 })
  const options = {
    targetId: 'cursor',
    kinds: ['plugin' as const],
    keys: ['plugin:kit'],
  }
  const plan1 = await service.run('preview-sync', options)
  await service.run('apply-sync', { ...options, revision: plan1.revision })

  const v2 = pluginFromFiles({
    '.cursor-plugin/plugin.json': Buffer.from(
      '{"name":"kit","version":"0.5.0"}',
    ).toString('base64'),
    'skills/hello/SKILL.md': Buffer.from(
      '---\nname: hello\ndescription: Hello\n---\nv2',
    ).toString('base64'),
  })!
  const overview = await service.run('overview', { checkDrift: false })
  await service.run('save-resource', {
    resource: v2,
    replace: true,
    revision: overview.resourceRevisions['plugin:kit'],
  })

  const pluginDir = join(home, '.cursor/plugins/local/kit')
  const skillDir = join(pluginDir, 'skills/hello')
  const watcher = watch(skillDir, () => {})
  try {
    const plan2 = await service.run('preview-sync', options)
    const applied = await service.run('apply-sync', {
      ...options,
      revision: plan2.revision,
    })
    expect(
      await readFile(join(skillDir, 'SKILL.md'), 'utf8'),
    ).toContain('v2')
    if (process.platform === 'win32') {
      expect(applied.warnings.some((w) => w.includes('原地增量更新'))).toBe(
        true,
      )
    }

    // Verify atomic rollback of in-place sync when a later operation in the same batch fails in commit phase
    const secondDir = join(home, '.cursor/plugins/local/other-dir')
    await mkdir(secondDir, { recursive: true })
    await writeFile(join(secondDir, 'a.txt'), 'a')
    const expectedState = await pathState(pluginDir)
    const secondState = await pathState(secondDir)
    await expect(
      applyFileOperations(home, [
        {
          path: pluginDir,
          expected: expectedState,
          files: {
            '.cursor-plugin/plugin.json': Buffer.from(
              '{"name":"kit","version":"0.6.0"}',
            ).toString('base64'),
            'skills/hello/SKILL.md': Buffer.from(
              '---\nname: hello\ndescription: Hello\n---\nv3-should-rollback',
            ).toString('base64'),
          },
        },
        {
          path: secondDir,
          expected: secondState,
          verifyTree: true,
          beforeFingerprint: 'wrong-fingerprint-triggers-commit-phase-failure',
          files: {
            'a.txt': Buffer.from('b').toString('base64'),
          },
        },
      ]),
    ).rejects.toThrow('同步目标内容已变化')
    expect(await readFile(join(skillDir, 'SKILL.md'), 'utf8')).toContain('v2')
  } finally {
    watcher.close()
  }
})

it('defers occupied old Pi package deletion on upgrade and protects Pi symlink instruction blocks', async () => {
  const { home, service } = await fixture()
  const v1 = pluginFromFiles({
    'plugin.json': Buffer.from('{"name":"kit","version":"0.4.0"}').toString(
      'base64',
    ),
    'skills/hello/SKILL.md': Buffer.from(
      '---\nname: hello\ndescription: Hello\n---\nv1',
    ).toString('base64'),
  })!
  await service.run('save-resource', { resource: v1 })
  const options = {
    targetId: 'pi',
    kinds: ['plugin' as const],
    keys: ['plugin:kit'],
  }
  const plan1 = await service.run('preview-sync', options)
  await service.run('apply-sync', { ...options, revision: plan1.revision })
  const settings1 = JSON.parse(
    await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
  )
  const oldPkgDir: string = settings1.packages[0]

  const v2 = pluginFromFiles({
    'plugin.json': Buffer.from('{"name":"kit","version":"0.5.0"}').toString(
      'base64',
    ),
    'skills/hello/SKILL.md': Buffer.from(
      '---\nname: hello\ndescription: Hello\n---\nv2',
    ).toString('base64'),
  })!
  const overview = await service.run('overview', { checkDrift: false })
  await service.run('save-resource', {
    resource: v2,
    replace: true,
    revision: overview.resourceRevisions['plugin:kit'],
  })

  const watcher = watch(join(oldPkgDir, 'skills/hello'), () => {})
  try {
    const plan2 = await service.run('preview-sync', options)
    await service.run('apply-sync', { ...options, revision: plan2.revision })
    const settings2 = JSON.parse(
      await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
    )
    expect(settings2.packages[0]).not.toBe(oldPkgDir)
  } finally {
    watcher.close()
  }

  // If oldPkgDir was deferred on Windows, cleanup should now remove it
  await service.run('apply-plugin-cleanup', { dryRun: false })
  await expect(lstat(oldPkgDir)).rejects.toThrow()

  // Pi symlink entry protects instruction block as unverified
  const piPkgs = join(home, '.pi/agent/agentweave-packages')
  const extTarget = join(home, 'external-pi-pkg')
  await mkdir(extTarget, { recursive: true })
  await symlink(extTarget, join(piPkgs, 'linked-kit'), 'junction')
  const piAgentsMd = join(home, '.pi/agent/AGENTS.md')
  await writeFile(
    piAgentsMd,
    '<!-- agentweave:linked-kit:start -->\nKeep Pi\n<!-- agentweave:linked-kit:end -->\n',
  )
  const inspected = await service.run('inspect-target-instructions', {
    targetIds: ['pi'],
  })
  expect(inspected.files.flatMap((f) => f.pluginBlocks)).toContainEqual(
    expect.objectContaining({ pluginName: 'linked-kit', status: 'unverified' }),
  )
})

it('preserves un-imported installer Pi packages on full sync and cleans them up once replaced by managed sync', async () => {
  const { home, service } = await fixture()
  const installerPkg = join(home, '.pi/agent/agentweave-packages/solo-kit')
  await mkdir(join(installerPkg, 'skills/hello'), { recursive: true })
  await writeFile(
    join(installerPkg, 'package.json'),
    JSON.stringify({ name: 'solo-kit', pi: { skills: ['./skills'] } }),
  )
  await writeFile(
    join(installerPkg, 'skills/hello/SKILL.md'),
    '---\nname: hello\ndescription: Hello\n---\ninstaller-v1',
  )
  await writeFile(
    join(installerPkg, '.agentweave-package.json'),
    JSON.stringify({ id: 'solo-kit', name: 'solo-kit', managedBy: 'installer' }),
  )
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  await writeFile(
    join(home, '.pi/agent/settings.json'),
    JSON.stringify({ packages: [installerPkg] }),
  )

  // 1. Full reconcile sync without solo-kit in central repo MUST NOT uninstall solo-kit
  const fullPreview = await service.run('preview-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
  })
  expect(fullPreview.changes).toEqual([])
  await service.run('apply-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
    revision: fullPreview.revision,
  })
  expect((await lstat(installerPkg)).isDirectory()).toBe(true)

  // 2. Central repo adds solo-kit v2 -> protected by default, and once preferred, replaces & cleans old installer dir
  const v2 = pluginFromFiles({
    'plugin.json': Buffer.from('{"name":"solo-kit","version":"0.2.0"}').toString(
      'base64',
    ),
    'skills/hello/SKILL.md': Buffer.from(
      '---\nname: hello\ndescription: Hello\n---\ncentral-v2',
    ).toString('base64'),
  })!
  await service.run('save-resource', { resource: v2 })

  const protectedPreview = await service.run('preview-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
    keys: ['plugin:solo-kit'],
  })
  expect(protectedPreview.choices).toContain('plugin:solo-kit')
  expect(protectedPreview.changes).toEqual([])

  const adoptPreview = await service.run('preview-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
    keys: ['plugin:solo-kit'],
    preferComponents: ['plugin:solo-kit'],
  })
  await service.run('apply-sync', {
    targetId: 'pi',
    kinds: ['plugin'],
    keys: ['plugin:solo-kit'],
    preferComponents: ['plugin:solo-kit'],
    revision: adoptPreview.revision,
  })
  const settingsAfter = JSON.parse(
    await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
  )
  expect(settingsAfter.packages).toHaveLength(1)
  expect(settingsAfter.packages[0]).not.toBe(installerPkg)
  await expect(lstat(installerPkg)).rejects.toThrow()
})
