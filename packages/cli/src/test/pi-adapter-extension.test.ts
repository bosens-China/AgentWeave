import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { applySync, previewSync } from '../adapters/index.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

const encode = (text: string) => Buffer.from(text).toString('base64')
const temps: string[] = []

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

it('exposes the unified Pi adapter out of the box with partial-plugin sync alongside custom unpack adapters', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-pi-ext-'))
  temps.push(home)
  const root = join(home, 'AgentWeave')
  const service = createService({ home, root })

  // Built-in full-plugin platform + Pi binary + custom unpack-only platform
  await installFixtureAgents(home, 'cursor', 'pi')
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  await mkdir(join(home, '.config/opencode'), { recursive: true })

  // Register a pure JSON adapter (pluginSupport: 'none')
  await service.run('save-adapter', {
    adapter: {
      id: 'opencode',
      name: 'OpenCode',
      root: '~/.config/opencode',
      mcp: {
        path: '~/.config/opencode/opencode.json',
        key: 'mcp',
        format: 'jsonc',
        variant: 'opencode',
      },
    },
  })

  // Verify the 3 tiers on overview.targets
  const overview = await service.run('overview', { checkDrift: false })
  const byId = new Map(overview.targets.map((t) => [t.id, t]))
  expect(byId.get('cursor')?.pluginSupport).toBe('full')
  expect(byId.get('pi')).toMatchObject({
    builtin: true,
    pluginSupport: 'partial',
  })
  expect(byId.get('opencode')?.pluginSupport).toBe('none')

  // 2) Distribute a Codex plugin (Skill + MCP + unsupported hooks) to Pi (partial plugin)
  const v1 = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(JSON.stringify({ name: 'kit' })),
      'skills/review/SKILL.md': encode(
        '---\nname: review\ndescription: Review v1\n---\nCheck diff v1',
      ),
      '.mcp.json': encode(
        JSON.stringify({
          mcpServers: { docs: { url: 'https://example.test/mcp' } },
        }),
      ),
      'hooks/hooks.json': encode('{}'),
    },
    {},
    'codex',
    true,
  )!
  await service.run('save-resource', { resource: v1 })

  const piScope = { targetId: 'pi', kinds: ['plugin'], keys: ['plugin:kit'] }
  const firstPlan = await service.run('preview-sync', piScope)
  expect(firstPlan.deliveries?.[0]).toMatchObject({
    key: 'plugin:kit',
    method: 'package',
    items: expect.arrayContaining([
      { key: 'skill:review', result: 'package' },
      expect.objectContaining({ key: 'mcp:docs', result: 'write' }),
      expect.objectContaining({ key: 'hooks', result: 'skip' }),
    ]),
  })
  expect(firstPlan.warnings.join(' ')).toContain('新增 MCP')

  await service.run('apply-sync', { ...piScope, revision: firstPlan.revision })

  // Skill is inside Pi local package & registered in settings.json; NOT duplicated into ~/.agents/skills
  const settings = JSON.parse(
    await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
  )
  expect(settings.packages).toHaveLength(1)
  expect(
    await readFile(
      join(settings.packages[0], 'skills/review/SKILL.md'),
      'utf8',
    ),
  ).toContain('Check diff v1')
  await expect(
    readFile(join(home, '.agents/skills/review/SKILL.md')),
  ).rejects.toHaveProperty('code', 'ENOENT')

  // MCP was automatically unpacked into ~/.pi/agent/mcp.json with native Pi variant
  const mcpConfig = JSON.parse(
    await readFile(join(home, '.pi/agent/mcp.json'), 'utf8'),
  )
  expect(mcpConfig.mcpServers.docs).toEqual({
    type: 'http',
    url: 'https://example.test/mcp',
  })

  // Re-preview is a clean no-op
  expect((await service.run('preview-sync', piScope)).changes).toEqual([])

  // 3) Update plugin (remove review skill + docs MCP, add audit skill): both package & unpacked MCP update cleanly
  const v2 = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(JSON.stringify({ name: 'kit' })),
      'skills/audit/SKILL.md': encode(
        '---\nname: audit\ndescription: Audit v2\n---\nAudit v2',
      ),
    },
    {},
    'codex',
    true,
  )!
  const revision = (await service.run('overview', { checkDrift: false }))
    .resourceRevisions['plugin:kit']
  await service.run('save-resource', {
    resource: v2,
    replace: true,
    revision,
  })

  const updatePlan = await service.run('preview-sync', piScope)
  expect(updatePlan.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: 'overwrite', key: 'plugin:kit' }),
    ]),
  )
  await service.run('apply-sync', { ...piScope, revision: updatePlan.revision })

  const settingsAfter = JSON.parse(
    await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
  )
  expect(settingsAfter.packages).toHaveLength(1)
  expect(
    await readFile(
      join(settingsAfter.packages[0], 'skills/audit/SKILL.md'),
      'utf8',
    ),
  ).toContain('Audit v2')
  await expect(
    readFile(join(settingsAfter.packages[0], 'skills/review/SKILL.md')),
  ).rejects.toHaveProperty('code', 'ENOENT')
  // Sync does not implicitly delete removed MCP; prune removes extra MCP explicitly
  const prunePlan = await service.run('preview-prune', {
    targetIds: ['pi'],
    kinds: ['mcp'],
  })
  expect(prunePlan.items).toContainEqual(
    expect.objectContaining({ kind: 'mcp', key: 'mcp:docs' }),
  )
  await service.run('apply-prune', {
    targetIds: ['pi'],
    kinds: ['mcp'],
    revision: prunePlan.revision,
  })
  const mcpAfter = JSON.parse(
    await readFile(join(home, '.pi/agent/mcp.json'), 'utf8'),
  )
  expect(mcpAfter.mcpServers?.docs).toBeUndefined()
})

async function installedPiKit() {
  const home = await mkdtemp(join(tmpdir(), 'aw-pi-update-'))
  temps.push(home)
  const repositoryRoot = join(home, 'repo')
  const skillText =
    '---\nname: review\ndescription: Review\n---\nCentral version'
  const files = {
    '.codex-plugin/plugin.json': encode('{"name":"kit"}'),
    '.mcp.json': encode(
      '{"mcpServers":{"docs":{"url":"https://example.test/mcp"}}}',
    ),
  }
  const withSkill = pluginFromFiles(
    { ...files, 'skills/review/SKILL.md': encode(skillText) },
    {},
    'codex',
    true,
  )!
  const onlyMcp = pluginFromFiles(files, {}, 'codex', true)!
  async function distribute(
    plugin: typeof withSkill,
    preferComponents: string[] = [],
  ) {
    const options = {
      home,
      repositoryRoot,
      targetId: 'pi',
      kinds: [plugin.kind],
      keys: ['plugin:kit'],
      resources: [plugin],
      preferComponents,
    }
    const plan = await previewSync(options)
    return applySync({ ...options, revision: plan.revision })
  }
  await distribute(withSkill)
  const piRoot = join(home, '.pi/agent')
  const readPackages = async (): Promise<string[]> =>
    JSON.parse(await readFile(join(piRoot, 'settings.json'), 'utf8')).packages
  const [installed] = await readPackages()
  return {
    distribute,
    installed,
    withSkill,
    onlyMcp,
    skillText,
    readPackages,
    piRoot,
  }
}

it('repairs a modified package in place deterministically and retains its declaration', async () => {
  const { distribute, installed, withSkill, skillText, readPackages } =
    await installedPiKit()
  const file = join(installed, 'skills/review/SKILL.md')
  await writeFile(file, 'edited locally')
  const repair = await distribute(withSkill)
  expect(repair.choices).toBeUndefined()
  expect(repair.changes).toContainEqual(
    expect.objectContaining({ action: 'overwrite', path: installed }),
  )
  expect(await readPackages()).toEqual([installed])
  expect(await readFile(file, 'utf8')).toBe(skillText)
  expect((await distribute(withSkill)).changes).toEqual([])
})

it('uninstalls the managed package when the selected update only provides MCP', async () => {
  const { distribute, installed, onlyMcp, readPackages, piRoot } =
    await installedPiKit()
  const update = await distribute(onlyMcp)
  expect(update.changes).toContainEqual(
    expect.objectContaining({
      action: 'delete',
      key: 'plugin:kit',
      path: installed,
    }),
  )
  expect(await readPackages()).toEqual([])
  await expect(
    readFile(join(installed, 'package.json')),
  ).rejects.toHaveProperty('code', 'ENOENT')
  expect(
    JSON.parse(await readFile(join(piRoot, 'mcp.json'), 'utf8')).mcpServers.docs
      .url,
  ).toBe('https://example.test/mcp')
  expect((await distribute(onlyMcp)).changes).toEqual([])
})

it('imports a native Pi local package into central workspace and reloads cleanly after editing on disk', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-pi-roundtrip-'))
  temps.push(home)
  const root = join(home, 'AgentWeave')
  const service = createService({ home, root })
  await installFixtureAgents(home, 'pi')

  const pkgDir = join(home, '.pi/agent/local-packs/demo-pack')
  await mkdir(join(pkgDir, 'skills/hello'), { recursive: true })
  await writeFile(
    join(pkgDir, 'package.json'),
    JSON.stringify({
      name: 'demo-pack',
      version: '1.0.0',
      pi: { skills: ['./skills'] },
    }),
  )
  await writeFile(
    join(pkgDir, 'skills/hello/SKILL.md'),
    '---\nname: hello\ndescription: Hello v1\n---\n\nHi v1\n',
  )
  await writeFile(
    join(home, '.pi/agent/settings.json'),
    JSON.stringify({ packages: [pkgDir] }),
  )

  const scanned = await service.run('scan', { targetIds: ['pi'] })
  const piPlugin = scanned.candidates.find(
    (c) => c.resource.kind === 'plugin' && c.resource.id === 'demo-pack',
  )
  expect(piPlugin).toBeDefined()

  await service.run('import', {
    targetIds: ['pi'],
    selections: [{ id: piPlugin!.id }],
  })

  // Edit the stored Pi plugin file directly on disk to force workspace re-parse
  await writeFile(
    join(root, 'store/plugins/demo-pack/skills/hello/SKILL.md'),
    '---\nname: hello\ndescription: Hello v2\n---\n\nHi v2\n',
  )
  const overview = await service.run('overview', { checkDrift: false })
  const reloaded = overview.resources.find(
    (r) => r.kind === 'plugin' && r.id === 'demo-pack',
  )
  expect(reloaded).toBeDefined()
  expect(reloaded?.components?.map((c) => c.id)).toEqual(['hello'])
})

it('expands ~/ paths in Pi settings.json and uninstalls deleted Pi plugins during selective sync', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-pi-tilde-del-'))
  temps.push(home)
  const root = join(home, 'AgentWeave')
  const service = createService({ home, root })
  await installFixtureAgents(home, 'pi')

  // 1) ~/ path in Pi settings.json resolves against home
  const tildePkg = join(home, 'custom-pi-packs/tilde-kit')
  await mkdir(join(tildePkg, 'skills/greet'), { recursive: true })
  await writeFile(
    join(tildePkg, 'package.json'),
    JSON.stringify({
      name: 'tilde-kit',
      version: '1.0.0',
      pi: { skills: ['./skills'] },
    }),
  )
  await writeFile(
    join(tildePkg, 'skills/greet/SKILL.md'),
    '---\nname: greet\ndescription: Greet\n---\n\nHello\n',
  )
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  await writeFile(
    join(home, '.pi/agent/settings.json'),
    JSON.stringify({ packages: ['~/custom-pi-packs/tilde-kit'] }),
  )

  const scanned = await service.run('scan', { targetIds: ['pi'] })
  expect(
    scanned.candidates.some(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'tilde-kit',
    ),
  ).toBe(true)

  // 2) Install a managed plugin to Pi, delete it from central, then selectively sync `plugin:kit` -> cleanly uninstalled
  const kit = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(JSON.stringify({ name: 'kit' })),
      'skills/review/SKILL.md': encode(
        '---\nname: review\ndescription: Review\n---\nBody',
      ),
    },
    {},
    'codex',
    true,
  )!
  await service.run('save-resource', { resource: kit })
  const scope = { targetId: 'pi', kinds: ['plugin'], keys: ['plugin:kit'] }
  const installPlan = await service.run('preview-sync', scope)
  await service.run('apply-sync', { ...scope, revision: installPlan.revision })

  const settingsInstalled = JSON.parse(
    await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
  )
  const managedPath = settingsInstalled.packages.find((p: string) =>
    p.includes(join('agentweave-packages', 'kit-')),
  )
  expect(managedPath).toBeDefined()

  await service.run('delete-resource', { key: 'plugin:kit' })
  const deletePlan = await service.run('preview-sync', scope)
  expect(deletePlan.changes).toContainEqual(
    expect.objectContaining({
      action: 'delete',
      key: 'plugin:kit',
      path: managedPath,
    }),
  )
  await service.run('apply-sync', { ...scope, revision: deletePlan.revision })

  const settingsAfter = JSON.parse(
    await readFile(join(home, '.pi/agent/settings.json'), 'utf8'),
  )
  expect(settingsAfter.packages).toEqual(['~/custom-pi-packs/tilde-kit'])
  await expect(
    readFile(join(managedPath, 'package.json')),
  ).rejects.toHaveProperty('code', 'ENOENT')
})
