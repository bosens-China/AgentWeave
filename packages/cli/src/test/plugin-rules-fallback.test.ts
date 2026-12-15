import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

const encode = (text: string) => Buffer.from(text).toString('base64')
const temps: string[] = []

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('CLI / Web plugin sync parity for rules fallback blocks and standard hooks', () => {
  it('syncs plugin rules fallback blocks alongside personal instructions on Pi without conflicts, cleans up on rule removal, and reports standard hooks delivery on Cursor', async () => {
    const home = await mkdtemp(join(tmpdir(), 'aw-cli-rules-fallback-'))
    temps.push(home)
    const root = join(home, 'AgentWeave')
    const service = createService({ home, root })

    await installFixtureAgents(home, 'pi', 'cursor')
    await mkdir(join(home, '.pi/agent'), { recursive: true })
    await mkdir(join(home, '.cursor'), { recursive: true })

    // 1. Save personal global rules + a standard plugin containing skills, rules, and portable hooks.json
    await service.run('save-resource', {
      resource: {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text: 'Personal global rule.',
      },
    })

    const pluginV1 = pluginFromFiles(
      {
        'plugin.json': encode(
          JSON.stringify({ name: 'team-kit', version: '1.0.0' }),
        ),
        'skills/review/SKILL.md': encode(
          '---\nname: review\ndescription: Review diffs\n---\nReview carefully.\n',
        ),
        'rules/style.md': encode(
          '---\ndescription: TS style\nglobs: "**/*.ts"\nalwaysApply: false\n---\nPrefer const.\n',
        ),
        'hooks.json': encode(
          JSON.stringify({
            hooks: {
              PreToolUse: [
                {
                  matcher: 'Bash',
                  command: '${PLUGIN_ROOT}/scripts/guard.sh',
                },
              ],
            },
          }),
        ),
      },
      {},
      'portable',
      true,
    )!
    await service.run('save-resource', { resource: pluginV1 })

    // 2. Sync BOTH instructions + plugin to Pi in a single sync plan
    const piScope = {
      targetId: 'pi',
      kinds: ['instructions', 'plugin'],
    }
    const plan1 = await service.run('preview-sync', piScope)
    expect(plan1.deliveries?.[0]).toMatchObject({
      key: 'plugin:team-kit',
      items: expect.arrayContaining([
        { key: 'skill:review', result: 'package' },
        {
          key: 'rules',
          result: 'write',
          path: join(home, '.pi/agent/AGENTS.md'),
        },
        expect.objectContaining({ key: 'hooks', result: 'skip' }),
      ]),
    })
    await service.run('apply-sync', { ...piScope, revision: plan1.revision })

    const piAgents1 = await readFile(join(home, '.pi/agent/AGENTS.md'), 'utf8')
    expect(piAgents1).toContain('<!-- agentweave:start -->')
    expect(piAgents1).toContain('Personal global rule.')
    expect(piAgents1).toContain('<!-- agentweave:team-kit:start -->')
    expect(piAgents1).toContain('> 适用范围：**/*.ts')
    expect(piAgents1).toContain('Prefer const.')

    // Re-preview is an exact no-op
    const noopPlan = await service.run('preview-sync', piScope)
    expect(noopPlan.changes).toEqual([])

    // 3. Sync the same plugin to Cursor: rules & standard hooks compile natively into the package
    const cursorScope = {
      targetId: 'cursor',
      kinds: ['plugin'],
      keys: ['plugin:team-kit'],
    }
    const cursorPlan = await service.run('preview-sync', cursorScope)
    expect(cursorPlan.deliveries?.[0]).toMatchObject({
      key: 'plugin:team-kit',
      method: 'package',
      items: expect.arrayContaining([
        { key: 'skill:review', result: 'package' },
        { key: 'rules', result: 'package' },
        { key: 'hooks', result: 'package' },
      ]),
    })
    await service.run('apply-sync', {
      ...cursorScope,
      revision: cursorPlan.revision,
    })
    const cursorHooksRaw = await readFile(
      join(home, '.cursor/plugins/local/team-kit/hooks/hooks.json'),
      'utf8',
    )
    const cursorHooks = JSON.parse(cursorHooksRaw)
    expect(cursorHooks.hooks.preToolUse[0]).toMatchObject({
      matcher: 'Bash',
      command: '${CURSOR_PLUGIN_ROOT}/scripts/guard.sh',
    })
    await expect(
      stat(join(home, '.cursor/rules/agentweave.mdc')),
    ).rejects.toThrow()

    // 4. Update plugin v2 with rules removed -> Pi automatically removes stale plugin rule block while preserving personal rules
    const pluginV2 = pluginFromFiles(
      {
        'plugin.json': encode(
          JSON.stringify({ name: 'team-kit', version: '2.0.0' }),
        ),
        'skills/review/SKILL.md': encode(
          '---\nname: review\ndescription: Review diffs v2\n---\nReview carefully v2.\n',
        ),
      },
      {},
      'portable',
      true,
    )!
    const rev = (await service.run('overview', { checkDrift: false }))
      .resourceRevisions['plugin:team-kit']
    await service.run('save-resource', {
      resource: pluginV2,
      replace: true,
      revision: rev,
    })

    const updatePlan = await service.run('preview-sync', piScope)
    await service.run('apply-sync', {
      ...piScope,
      revision: updatePlan.revision,
    })
    const piAgents2 = await readFile(join(home, '.pi/agent/AGENTS.md'), 'utf8')
    expect(piAgents2).toContain('Personal global rule.')
    expect(piAgents2).not.toContain('agentweave:team-kit')
  })
})
