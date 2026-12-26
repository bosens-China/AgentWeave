import { afterEach, beforeEach, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createService } from '../service/index.js'
import { convertPlugin } from '../adapters/plugin/plugin-plan.js'
import { discoverResources, pluginFromFiles } from '../central/plugin/plugin.js'
import { installFixtureAgents } from './installed-fixture.js'
import type { SyncRequest } from '@agentweave/protocol'

let home: string
let service: ReturnType<typeof createService>
const encode = (text: string) => Buffer.from(text).toString('base64')
const skill = (body: string) =>
  '---\nname: review\ndescription: Review code\n---\n' + body
const scope: SyncRequest = {
  targetId: 'opencode',
  kinds: ['plugin'],
  keys: ['plugin:pack'],
}
const plugin = (name = 'pack', body = 'plugin') =>
  pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(JSON.stringify({ name })),
      'skills/review/SKILL.md': encode(skill(body)),
      '.mcp.json': encode(
        JSON.stringify({
          mcpServers: {
            demo: { command: 'node', args: ['./server/main.cjs'] },
          },
        }),
      ),
      'server/main.cjs': encode(
        'console.log(JSON.parse(require("node:fs").readFileSync("server/message.json")).value)',
      ),
      'server/message.json': encode('{"value":"runtime-ok"}'),
    },
    {},
    'codex',
    true,
  )!
async function file(path: string, text: string) {
  const full = join(home, path)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, text)
  return full
}
async function apply(request: SyncRequest) {
  const plan = await service.run('preview-sync', request)
  await service.run('apply-sync', { ...request, revision: plan.revision })
  return plan
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-delivery-'))
  service = createService({ home, root: join(home, 'central') })
  await installFixtureAgents(home, 'codex', 'cursor', 'claude', 'antigravity')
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
  await service.run('save-adapter', {
    adapter: {
      id: 'openclaw',
      name: 'OpenClaw',
      root: '~/.openclaw',
    },
  })
  await mkdir(join(home, '.config/opencode'), { recursive: true })
  await mkdir(join(home, '.openclaw'), { recursive: true })
})
afterEach(() => rm(home, { recursive: true, force: true }))

it('unpacks plugin components for external adapters and warns about newly added MCP servers', async () => {
  await service.run('save-resource', { resource: plugin() })
  const result = await apply(scope)
  expect(result.warnings.join(' ')).toContain('新增 MCP')
  expect(
    await readFile(
      join(home, '.config/opencode/skills/review/SKILL.md'),
      'utf8',
    ),
  ).toContain('plugin')
  const config = JSON.parse(
    await readFile(join(home, '.config/opencode/opencode.json'), 'utf8'),
  )
  const [bin, ...args] = config.mcp.servers.demo.command
  expect(execFileSync(bin, args, { cwd: home, encoding: 'utf8' }).trim()).toBe(
    'runtime-ok',
  )
  expect((await service.run('preview-sync', scope)).changes).toEqual([])
  expect(
    (await apply({ ...scope, targetId: 'openclaw' })).warnings.join(' '),
  ).toContain('mcp:demo')
})

it('authoritatively deletes removed plugin skills and updates changed ones via parent ownership', async () => {
  await service.run('save-resource', { resource: plugin('pack', 'v1') })
  await apply(scope)
  const reviewSkill = join(home, '.config/opencode/skills/review/SKILL.md')
  expect(await readFile(reviewSkill, 'utf8')).toContain('v1')

  // Simulate user editing the unpacked plugin skill; plugin update stays authoritative
  await writeFile(reviewSkill, skill('local-tweak'))
  const updated = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(JSON.stringify({ name: 'pack' })),
      'skills/next-skill/SKILL.md': encode(
        '---\nname: next-skill\ndescription: New skill\n---\nv2',
      ),
    },
    {},
    'codex',
    true,
  )!
  const revision = (await service.run('overview', { checkDrift: false }))
    .resourceRevisions['plugin:pack']
  await service.run('save-resource', {
    resource: updated,
    replace: true,
    revision,
  })
  const plan = await apply(scope)
  expect(plan.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: 'add', key: 'skill:next-skill' }),
    ]),
  )
  expect(
    await readFile(
      join(home, '.config/opencode/skills/next-skill/SKILL.md'),
      'utf8',
    ),
  ).toContain('v2')
  // Sync does not implicitly delete removed components; prune cleans them explicitly
  const prunePlan = await service.run('preview-prune', {
    targetIds: ['opencode'],
  })
  expect(prunePlan.items.map((i) => i.key).sort()).toEqual([
    'mcp:demo',
    'skill:review',
  ])
  await service.run('apply-prune', {
    targetIds: ['opencode'],
    revision: prunePlan.revision,
  })
  await expect(readFile(reviewSkill)).rejects.toHaveProperty('code', 'ENOENT')
})

it('overwrites existing standalone component when unpacking plugin and keeps standalone skill after standalone overwrite', async () => {
  const existing = await file(
    '.config/opencode/skills/review/SKILL.md',
    skill('personal'),
  )
  await service.run('save-resource', { resource: plugin() })
  // Plugin unpack directly overwrites existing global skill without blocking conflict
  await apply(scope)
  expect(await readFile(existing, 'utf8')).toBe(skill('plugin'))

  // Distributing a standalone skill later overwrites the unpacked copy cleanly and detaches plugin ownership
  await service.run('create-resource', {
    kind: 'skill',
    id: 'review',
    description: 'Standalone review',
    text: 'standalone-wins',
  })
  await apply({ targetId: 'opencode', kinds: ['skill'] })
  expect(await readFile(existing, 'utf8')).toContain('standalone-wins')

  // Removing the plugin afterwards must NOT delete or overwrite the standalone skill
  service = createService({ home, root: join(home, 'central') })
  await service.run('delete-resource', { key: 'plugin:pack' })
  await apply({ targetId: 'opencode', kinds: ['plugin'] })
  expect(await readFile(existing, 'utf8')).toContain('standalone-wins')
})

it('keeps reused resources after the final reference is released and removes managed copies', async () => {
  const original = await file(
    '.config/opencode/skills/review/SKILL.md',
    skill('plugin'),
  )
  for (const name of ['one', 'two']) {
    const p = plugin(name)
    await service.run('save-resource', { resource: p })
    await apply({ ...scope, keys: ['plugin:' + name] })
  }
  await service.run('delete-resource', { key: 'plugin:one' })
  await apply({ targetId: 'opencode', kinds: ['plugin'] })
  let raw = await readFile(join(home, '.config/opencode/opencode.json'), 'utf8')
  expect(raw).toContain('main.cjs')
  await service.run('delete-resource', { key: 'plugin:two' })
  await apply({ targetId: 'opencode', kinds: ['plugin'] })
  // Sync does not implicitly delete unpacked copies; prune cleans extra MCP cleanly
  const prunePlan = await service.run('preview-prune', {
    targetIds: ['opencode'],
    kinds: ['mcp'],
  })
  await service.run('apply-prune', {
    targetIds: ['opencode'],
    kinds: ['mcp'],
    revision: prunePlan.revision,
  })
  raw = await readFile(join(home, '.config/opencode/opencode.json'), 'utf8')
  expect(raw).not.toContain('main.cjs')
  expect(await readFile(original, 'utf8')).toBe(skill('plugin'))
})

it('honors edited central plugin files after restart and does not copy missing MCP entries', async () => {
  const foreign = pluginFromFiles(
    {
      '.claude-plugin/plugin.json': encode('{"name":"pack"}'),
      'skills/review/SKILL.md': encode(skill('foreign')),
    },
    {},
    'claude',
    true,
  )!
  await service.run('save-resource', { resource: foreign })
  await rm(join(home, 'central/store/plugins/pack/skills'), {
    recursive: true,
    force: true,
  })
  service = createService({ home, root: join(home, 'central') })
  expect(
    (await service.run('overview', { checkDrift: false })).resources[0]
      .components,
  ).toEqual([])
  expect((await service.run('preview-sync', scope)).changes).toEqual([])
  const broken = plugin('broken')
  delete broken.files!['server/main.cjs']
  await service.run('save-resource', { resource: broken })
  const plan = await service.run('preview-sync', {
    ...scope,
    keys: ['plugin:broken'],
  })
  expect(plan.warnings.join(' ')).toContain('server/main.cjs')
  expect(plan.changes.some((c) => c.kind === 'mcp')).toBe(false)
})

it('launches a converted package MCP outside its installation directory', async () => {
  const pack = convertPlugin(
    plugin(),
    { id: 'claude', name: 'Claude Code', plugin: { kind: 'claude' } },
    [],
  )
  const root = join(home, 'installed')
  for (const [name, bytes] of Object.entries(pack.files)) {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(bytes, 'base64'))
  }
  const { command, args } = JSON.parse(
    await readFile(join(root, '.mcp.json'), 'utf8'),
  ).mcpServers.demo
  expect(
    execFileSync(
      command,
      args.map((v: string) => v.replaceAll('${CLAUDE_PLUGIN_ROOT}', root)),
      { cwd: home, encoding: 'utf8' },
    ).trim(),
  ).toBe('runtime-ok')
})

it('rewrites ${PLUGIN_ROOT} directly for native plugin targets without wrapping in .agentweave-runtime', () => {
  const portable = pluginFromFiles(
    {
      'plugin.json': encode(JSON.stringify({ name: 'native-root-kit' })),
      'skills/review/SKILL.md': encode(skill('native-root')),
      'mcp.json': encode(
        JSON.stringify({
          mcpServers: {
            local: {
              command: 'node',
              args: [
                '${PLUGIN_ROOT}/scripts/server.cjs',
                '--root',
                '${PLUGIN_ROOT}',
              ],
              env: {
                ASSETS_DIR: '${PLUGIN_ROOT}/assets',
                API_TOKEN: '${API_TOKEN}',
              },
            },
          },
        }),
      ),
      'scripts/server.cjs': encode('console.log("native-ok")\n'),
      'assets/info.json': encode('{"ok":true}\n'),
    },
    {},
    'portable',
    true,
  )!

  const targets = [
    {
      id: 'codex',
      name: 'Codex',
      kind: 'codex' as const,
      mcpFile: 'mcp.json',
      rootVar: '${PLUGIN_ROOT}',
      tokenVar: '${API_TOKEN}',
      expectedType: 'stdio',
    },
    {
      id: 'claude',
      name: 'Claude Code',
      kind: 'claude' as const,
      mcpFile: '.mcp.json',
      rootVar: '${CLAUDE_PLUGIN_ROOT}',
      tokenVar: '${API_TOKEN}',
      expectedType: undefined,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      kind: 'cursor' as const,
      mcpFile: 'mcp.json',
      rootVar: '${CURSOR_PLUGIN_ROOT}',
      tokenVar: '${env:API_TOKEN}',
      expectedType: undefined,
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      kind: 'antigravity' as const,
      mcpFile: 'mcp_config.json',
      rootVar: '${PLUGIN_ROOT}',
      tokenVar: '${API_TOKEN}',
      expectedType: undefined,
    },
  ]

  for (const spec of targets) {
    const warnings: string[] = []
    const converted = convertPlugin(
      portable,
      { id: spec.id, name: spec.name, plugin: { kind: spec.kind } },
      warnings,
    )
    expect(
      Object.keys(converted.files).some((p) =>
        p.startsWith('.agentweave-runtime/'),
      ),
    ).toBe(false)
    expect(converted.files).toHaveProperty('scripts/server.cjs')
    expect(converted.files).toHaveProperty('assets/info.json')
    const server = JSON.parse(
      Buffer.from(converted.files[spec.mcpFile], 'base64').toString('utf8'),
    ).mcpServers.local
    expect(server).toMatchObject({
      command: 'node',
      args: [`${spec.rootVar}/scripts/server.cjs`, '--root', spec.rootVar],
      env: {
        ASSETS_DIR: `${spec.rootVar}/assets`,
        API_TOKEN: spec.tokenVar,
      },
      ...(spec.expectedType && { type: spec.expectedType }),
    })
  }
})

it('keeps a conflicting standalone skill and delivers the rest when the package would shadow it', async () => {
  const existing = await file(
    '.gemini/config/skills/review/SKILL.md',
    skill('personal'),
  )
  await service.run('save-resource', { resource: plugin() })
  const first = await apply({ ...scope, targetId: 'antigravity' })
  expect(first.deliveries?.[0]).toMatchObject({
    method: 'package',
    status: 'missing',
  })
  // Native plugin installs independently without modifying or being blocked by standalone global skill
  expect(await readFile(existing, 'utf8')).toBe(skill('personal'))
  expect(first.changes.some((c) => c.kind === 'plugin')).toBe(true)
})

it.skipIf(process.platform === 'win32')(
  'groups aliases of the same Skill without merging independent directories',
  async () => {
    const path = await file('.agents/skills/review/SKILL.md', skill('same'))
    await mkdir(join(home, '.config/opencode/skills'), { recursive: true })
    await symlink(
      dirname(path),
      join(home, '.config/opencode/skills/alias'),
      'dir',
    )
    await file(
      '.config/opencode/skills/independent/review/SKILL.md',
      skill('same'),
    )
    const rows = (await service.run('scan')).candidates.filter(
      (c) => c.resource.name === 'review',
    )
    expect(rows).toHaveLength(2)
    expect(
      rows.some(
        (c) => c.readers?.includes('opencode') && c.readers?.includes('codex'),
      ),
    ).toBe(true)
  },
)

it('deterministically overwrites an existing native package and reports untracked after central removal', async () => {
  const path = await file(
    '.cursor/plugins/local/pack/.cursor-plugin/plugin.json',
    '{"name":"pack","description":"original"}',
  )
  const pack = plugin()
  await service.run('save-resource', { resource: pack })
  const request = { ...scope, targetId: 'cursor' }
  const overwritten = await apply(request)
  expect(overwritten.choices).toBeUndefined()
  expect(overwritten.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:pack', action: 'overwrite' }),
  )
  expect(await readFile(path, 'utf8')).not.toContain('original')
  await service.run('delete-resource', { key: 'plugin:pack' })
  const afterRemove = await service.run('preview-sync', {
    targetId: 'cursor',
    kinds: ['plugin'],
  })
  expect(afterRemove.changes).toEqual([])
  expect(afterRemove.untracked).toContainEqual(
    expect.objectContaining({ key: 'plugin:pack', reason: 'not-in-store' }),
  )
})

it('reports the chosen provider for each conflicting plugin and never writes a broken MCP dependency', async () => {
  const one = plugin('one', 'first')
  const two = plugin('two', 'second')
  one.files!['server/package.json'] = encode(
    '{"dependencies":{"missing-package":"1.0.0"}}',
  )
  for (const resource of [one, two])
    await service.run('save-resource', { resource })
  const result = await apply({
    ...scope,
    keys: ['plugin:one', 'plugin:two'],
    preferComponents: ['plugin:two/skill:review'],
  })
  const outcome = (id: string, key: string) =>
    result.deliveries
      ?.find((d) => d.key === id)
      ?.items.find((i) => i.key === key)
  expect(outcome('plugin:one', 'skill:review')?.result).toBe('conflict')
  expect(outcome('plugin:two', 'skill:review')?.result).toBe('write')
  expect(outcome('plugin:one', 'mcp:demo')?.reason).toContain('missing-package')
  expect(outcome('plugin:two', 'mcp:demo')?.result).toBe('write')
})

it.skipIf(process.platform === 'win32')(
  'preserves symlinked private skill targets when syncing or pruning symlink aliases',
  async () => {
    const path = await file(
      '.config/opencode/skills/review/SKILL.md',
      skill('shared'),
    )
    await mkdir(join(home, '.claude/skills'), { recursive: true })
    const aliasPath = join(home, '.claude/skills/alias')
    await symlink(dirname(path), aliasPath, 'dir')
    const request = { targetId: 'opencode', kinds: ['skill'] as ['skill'] }
    const kept = await apply(request)
    expect(kept.changes).toEqual([])
    expect(kept.untracked).toContainEqual(
      expect.objectContaining({ key: 'skill:review', reason: 'not-in-store' }),
    )

    const prunePlan = await service.run('preview-prune', {
      targetIds: ['claude'],
      kinds: ['skill'],
    })
    expect(prunePlan.items).toContainEqual(
      expect.objectContaining({
        path: aliasPath,
        isSymlink: true,
      }),
    )
    await service.run('apply-prune', {
      targetIds: ['claude'],
      kinds: ['skill'],
      revision: prunePlan.revision,
    })
    expect(await readFile(path, 'utf8')).toContain('shared')
  },
)

it('reports partial delivery on external adapter when plugin has unsupported hooks/commands', async () => {
  const resource = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode('{"name":"pack"}'),
      'skills/review/SKILL.md': encode(skill('sample')),
      'commands/review.md': encode('command'),
      'hooks/hooks.json': encode('{}'),
    },
    {},
    'codex',
    true,
  )!
  await service.run('save-resource', { resource })
  const request = { ...scope, targetId: 'opencode' }
  const key = 'plugin:pack'
  const status = async () =>
    (await service.run('sync-status')).find(
      (row) => row.targetId === 'opencode',
    )!
  expect((await status()).statuses[key]).toBe('missing')
  await apply(request)
  expect((await service.run('preview-sync', request)).changes).toEqual([])
  const row = await status()
  expect(row.statuses[key]).toBe('partial')
  expect(
    row.details?.[key]?.componentIssues?.map((issue) => issue.name).sort(),
  ).toEqual(['commands', 'hooks'])
  expect(
    row.details?.[key]?.componentIssues?.every((issue) =>
      issue.reason.includes('组件适配'),
    ),
  ).toBe(true)
})

it('preserves native manifests, Cursor rules, Pi package extensions, and migrates legacy Antigravity layout for multi-platform third-party plugins', async () => {
  const multiPlatform = pluginFromFiles(
    {
      'plugin.json': encode(JSON.stringify({ name: 'ponytail-demo' })),
      '.codex-plugin/plugin.json': encode(
        JSON.stringify({
          name: 'ponytail-demo',
          version: '5.4.0',
          description: 'Lazy senior dev mode.',
          skills: './skills/',
          hooks: './hooks/claude-codex-hooks.json',
        }),
      ),
      '.claude-plugin/plugin.json': encode(
        JSON.stringify({
          name: 'ponytail-demo',
          version: '5.4.0',
          description: 'Lazy senior dev mode.',
          hooks: ['./hooks/claude-codex-hooks.json'],
        }),
      ),
      '.cursor/rules/ponytail-demo.mdc': encode(
        '---\nalwaysApply: true\n---\nStay lazy.\n',
      ),
      'hooks/claude-codex-hooks.json': encode(
        JSON.stringify({
          hooks: {
            SessionStart: [
              {
                matcher: 'startup|resume',
                hooks: [
                  {
                    type: 'command',
                    command: 'node hooks/activate.js',
                    statusMessage: 'Loading...',
                  },
                ],
              },
            ],
          },
        }),
      ),
      'hooks/activate.js': encode('module.exports = {}\n'),
      'package.json': encode(
        JSON.stringify({
          name: '@example/ponytail-demo',
          version: '5.4.0',
          keywords: ['pi-package'],
          pi: {
            extensions: ['./pi-extension/index.js'],
            skills: ['./skills'],
          },
        }),
      ),
      'pi-extension/index.js': encode('export default function () {}\n'),
      'skills/demo/SKILL.md': encode(skill('demo')),
    },
    {},
    undefined,
  )!
  expect(multiPlatform.format).toBe('codex')

  // Claude passthrough keeps native .claude-plugin/plugin.json and hooks
  const claudeOut = convertPlugin(
    multiPlatform,
    { id: 'claude', name: 'Claude Code', plugin: { kind: 'claude' } },
    [],
  )
  const claudeManifest = JSON.parse(
    Buffer.from(
      claudeOut.files['.claude-plugin/plugin.json'],
      'base64',
    ).toString('utf8'),
  )
  expect(claudeManifest.version).toBe('5.4.0')
  expect(claudeManifest.hooks).toEqual(['./hooks/claude-codex-hooks.json'])

  // Cursor gets real metadata, .cursor/rules/*.mdc overlay, and no dangling Codex hooks field
  const cursorOut = convertPlugin(
    multiPlatform,
    { id: 'cursor', name: 'Cursor', plugin: { kind: 'cursor' } },
    [],
  )
  const cursorManifest = JSON.parse(
    Buffer.from(
      cursorOut.files['.cursor-plugin/plugin.json'],
      'base64',
    ).toString('utf8'),
  )
  expect(cursorManifest.version).toBe('5.4.0')
  expect(cursorManifest.description).toBe('Lazy senior dev mode.')
  expect(cursorManifest.hooks).toBeUndefined()
  expect(cursorOut.files['rules/ponytail-demo.mdc']).toBeDefined()

  // Antigravity migrates an existing legacy `.antigravity-plugin/plugin.json` directory cleanly
  await file(
    '.gemini/config/plugins/ponytail-demo/.antigravity-plugin/plugin.json',
    JSON.stringify({ name: 'ponytail-demo', version: '1.0.0' }),
  )
  await file(
    '.gemini/config/plugins/ponytail-demo/skills/demo/SKILL.md',
    skill('old'),
  )
  await service.run('save-resource', { resource: multiPlatform })
  const demoScope = {
    kinds: ['plugin'] as ['plugin'],
    keys: ['plugin:ponytail-demo'],
  }
  const agyPreview = await service.run('preview-sync', {
    ...demoScope,
    targetId: 'antigravity',
  })
  expect(
    agyPreview.warnings.some((w) => w.includes('目标已有无法识别的内容')),
  ).toBe(false)
  expect(agyPreview.choices).toBeUndefined()
  expect(agyPreview.changes).toContainEqual(
    expect.objectContaining({ key: 'plugin:ponytail-demo', action: 'overwrite' }),
  )
  await apply({
    ...demoScope,
    targetId: 'antigravity',
  })
  const migratedManifest = JSON.parse(
    await readFile(
      join(home, '.gemini/config/plugins/ponytail-demo/plugin.json'),
      'utf8',
    ),
  )
  expect(migratedManifest).toMatchObject({
    $schema: 'https://antigravity.google/schemas/v1/plugin.json',
    name: 'ponytail-demo',
    version: '5.4.0',
    description: 'Lazy senior dev mode.',
  })

  // Pi delivers native pi-extension/index.js and package.json pi field
  await installFixtureAgents(home, 'pi')
  const piResult = await apply({ ...demoScope, targetId: 'pi' })
  const piPkgChange = piResult.changes.find((c) => c.kind === 'plugin')
  expect(piPkgChange).toBeDefined()
  const piPkgJson = JSON.parse(
    await readFile(join(piPkgChange!.path, 'package.json'), 'utf8'),
  )
  expect(piPkgJson.version).toBe('5.4.0')
  expect(piPkgJson.pi).toEqual({
    extensions: ['./pi-extension/index.js'],
    skills: ['./skills'],
  })
  expect(
    await readFile(join(piPkgChange!.path, 'pi-extension/index.js'), 'utf8'),
  ).toContain('export default')
})

it('preserves Codex envVars in portableMcpTypes convertPlugin output and skips unrelated hooks warnings on cross-format passthrough', () => {
  const portableWithEnvVars = pluginFromFiles(
    {
      'plugin.json': encode(JSON.stringify({ name: 'env-vars-kit' })),
      'skills/review/SKILL.md': encode(skill('env-vars')),
      'mcp.json': encode(
        JSON.stringify({
          mcpServers: {
            db: {
              command: 'node',
              args: ['${PLUGIN_ROOT}/scripts/db.cjs'],
              env: { FIXED: '1' },
              envVars: ['DB_TOKEN', 'DB_REGION'],
            },
          },
        }),
      ),
      'scripts/db.cjs': encode('console.log("ok")\n'),
    },
    {},
    'portable',
    true,
  )!

  const codexOut = convertPlugin(
    portableWithEnvVars,
    { id: 'codex', name: 'Codex', plugin: { kind: 'codex' } },
    [],
  )
  const codexDb = JSON.parse(
    Buffer.from(codexOut.files['mcp.json'], 'base64').toString('utf8'),
  ).mcpServers.db
  expect(codexDb).toMatchObject({
    type: 'stdio',
    command: 'node',
    env: { FIXED: '1' },
    envVars: ['DB_TOKEN', 'DB_REGION'],
  })

  // Cross-format passthrough to Claude uses native Claude manifest hooks/components rather than Codex's
  const codexWithHooksClaudeWithout = pluginFromFiles(
    {
      '.codex-plugin/plugin.json': encode(
        JSON.stringify({
          name: 'cross-pass',
          version: '1.0.0',
          hooks: './codex-hooks.json',
        }),
      ),
      '.claude-plugin/plugin.json': encode(
        JSON.stringify({
          name: 'cross-pass',
          version: '1.0.0',
        }),
      ),
      'codex-hooks.json': encode('{}'),
      'skills/review/SKILL.md': encode(skill('pass')),
    },
    {},
    'codex',
  )!
  expect(codexWithHooksClaudeWithout.unsupported).toContain('hooks')
  const claudeWarnings: string[] = []
  convertPlugin(
    codexWithHooksClaudeWithout,
    { id: 'claude', name: 'Claude Code', plugin: { kind: 'claude' } },
    claudeWarnings,
  )
  expect(claudeWarnings.some((w) => w.includes('原生 hooks'))).toBe(false)
})

it('aligns slimmed Pi packages in scan inboundCandidates without false conflicts and discovers legacy .antigravity-plugin directories', async () => {
  await installFixtureAgents(home, 'pi')
  const slimmedCentral = pluginFromFiles(
    {
      'plugin.json': encode(JSON.stringify({ name: 'ponytail-slim' })),
      '.codex-plugin/plugin.json': encode(
        JSON.stringify({
          name: 'ponytail-slim',
          version: '5.4.0',
          description: 'Slimmed Pi test',
          skills: './skills/',
        }),
      ),
      'package.json': encode(
        JSON.stringify({
          name: '@example/ponytail-slim',
          version: '5.4.0',
          keywords: ['pi-package'],
          files: ['skills/', 'pi-extension/', '!pi-extension/test/'],
          pi: {
            extensions: ['./pi-extension/index.js'],
            skills: ['./skills'],
          },
        }),
      ),
      'pi-extension/index.js': encode('export default function () {}\n'),
      'pi-extension/test/index.test.js': encode('test("skip")\n'),
      'assets/screenshot.png': encode('binary-image'),
      'skills/review/SKILL.md': encode(skill('demo')),
    },
    {},
    undefined,
  )!

  await service.run('save-resource', { resource: slimmedCentral })
  await apply({
    targetId: 'pi',
    kinds: ['plugin'],
    keys: ['plugin:ponytail-slim'],
  })

  const scan = await service.run('scan', { targetIds: ['pi'] })
  const candidate = scan.candidates.find(
    (c) => c.resource.kind === 'plugin' && c.resource.id === 'ponytail-slim',
  )
  expect(candidate).toBeDefined()
  expect(candidate!.status).toBe('same')
  expect(candidate!.conflictWithRepository).not.toBe(true)

  // discoverResources recognizes pure .antigravity-plugin/plugin.json directory
  const discovered = discoverResources(
    {
      '.antigravity-plugin/plugin.json': encode(
        JSON.stringify({ name: 'legacy-agy-only', version: '1.0.0' }),
      ),
      'skills/review/SKILL.md': encode(skill('legacy-agy')),
    },
    {},
    'legacy-agy-only',
  )
  expect(discovered).toHaveLength(1)
  expect(discovered[0]).toMatchObject({
    kind: 'plugin',
    id: 'legacy-agy-only',
    format: 'antigravity',
  })
})
