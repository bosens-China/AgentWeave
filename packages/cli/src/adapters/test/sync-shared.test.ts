import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { installFixtureAgents } from '../../test/installed-fixture.js'
import { saveExternalAdapter } from '../external/external.js'
import { resolveTargets } from '../targets.js'
import { applyPrune, previewPrune } from '../prune/index.js'
import { applySync, previewSync } from '../index.js'
import type { SyncOptions } from '../types.js'
import { bytes, docsPlugin, home, sync } from './sync-fixture.js'

it('shares ~/.agents/skills across Codex and Cursor using usedBy reference tracking', async () => {
  await installFixtureAgents(home, 'codex', 'cursor')
  const skill = {
    kind: 'skill' as const,
    id: 'review',
    name: 'review',
    files: {
      'SKILL.md': bytes(
        '---\nname: review\ndescription: Review\n---\nCheck diff',
      ),
    },
  }
  const sharedPath = join(home, '.agents/skills/review/SKILL.md')
  await sync({ home, targetId: 'codex', kinds: ['skill'], resources: [skill] })
  expect(await readFile(sharedPath, 'utf8')).toContain('Check diff')

  // Syncing the same skill to Cursor writes to ~/.agents/skills (reuses single copy) and records usedBy
  const cursorPlan = await previewSync({
    home,
    targetId: 'cursor',
    kinds: ['skill'],
    resources: [skill],
  })
  expect(cursorPlan.changes).toEqual([])
  expect(cursorPlan.tracking).toBe(true)
  await applySync({
    home,
    targetId: 'cursor',
    kinds: ['skill'],
    resources: [skill],
    revision: cursorPlan.revision,
  })

  // Reconciling Codex to empty keeps the file and reports untracked (sync never implicitly deletes)
  const codexRemove = await previewSync({
    home,
    targetId: 'codex',
    kinds: ['skill'],
    resources: [],
  })
  expect(codexRemove.changes).toEqual([])
  expect(codexRemove.untracked).toContainEqual(
    expect.objectContaining({
      kind: 'skill',
      key: 'skill:review',
      shared: true,
    }),
  )
  expect(await readFile(sharedPath, 'utf8')).toContain('Check diff')

  // Single-target prune keeps shared pool conservatively unless --clean-shared is passed
  const singlePrune = await previewPrune({
    home,
    targetIds: ['codex'],
    kinds: ['skill'],
    resources: [],
  })
  expect(singlePrune.items).toEqual([])
  expect(singlePrune.skipped).toContainEqual(
    expect.objectContaining({
      kind: 'skill',
      key: 'skill:review',
      reason: 'shared-in-use',
    }),
  )

  // Unified multi-target prune covering all shared-pool consumers cleans ~/.agents/skills/
  const unifiedPrune = await previewPrune({
    home,
    allTargets: true,
    kinds: ['skill'],
    resources: [],
  })
  expect(unifiedPrune.unifiedSharedPool).toBe(true)
  expect(unifiedPrune.items).toContainEqual(
    expect.objectContaining({
      kind: 'skill',
      key: 'skill:review',
      shared: true,
    }),
  )
  await applyPrune({
    home,
    allTargets: true,
    kinds: ['skill'],
    resources: [],
    revision: unifiedPrune.revision,
  })
  await expect(readFile(sharedPath)).rejects.toHaveProperty('code', 'ENOENT')
})

it('warns on Cursor private skill duplicates and removes them when cleanDuplicates is enabled', async () => {
  await installFixtureAgents(home, 'codex', 'cursor')
  const priv = join(home, '.cursor/skills/review')
  const shared = join(home, '.agents/skills/review')
  await mkdir(priv, { recursive: true })
  await mkdir(shared, { recursive: true })
  await writeFile(
    join(priv, 'SKILL.md'),
    '---\nname: review\ndescription: Review\n---\nOld private copy',
  )
  await writeFile(
    join(shared, 'SKILL.md'),
    '---\nname: review\ndescription: Review\n---\nShared copy',
  )
  const skill = {
    kind: 'skill' as const,
    id: 'review',
    name: 'review',
    files: {
      'SKILL.md': bytes(
        '---\nname: review\ndescription: Review\n---\nShared copy',
      ),
    },
  }
  const plan = await previewSync({
    home,
    targetId: 'cursor',
    kinds: ['skill'],
    resources: [skill],
  })
  expect(plan.warnings.join(' ')).toContain('私有目录')

  const cleanup = await sync({
    home,
    targetId: 'cursor',
    kinds: ['skill'],
    resources: [skill],
    cleanDuplicates: true,
  })
  expect(cleanup.changes).toContainEqual(
    expect.objectContaining({ action: 'delete', path: priv }),
  )
  await expect(readFile(join(priv, 'SKILL.md'))).rejects.toHaveProperty(
    'code',
    'ENOENT',
  )
  expect(await readFile(join(shared, 'SKILL.md'), 'utf8')).toContain(
    'Shared copy',
  )
})

it('supports shared ~/.agents/skills pool for external JSON adapters', async () => {
  await installFixtureAgents(home, 'codex')
  const repositoryRoot = join(home, 'AgentWeave')
  await mkdir(join(home, '.pi/agent'), { recursive: true })
  await saveExternalAdapter(repositoryRoot, {
    id: 'pi',
    name: 'Pi',
    root: '~/.pi/agent',
    usesSharedSkills: true,
    instructions: '~/.pi/agent/AGENTS.md',
  })
  const skill = {
    kind: 'skill' as const,
    id: 'review',
    name: 'review',
    files: {
      'SKILL.md': bytes('---\nname: review\ndescription: Review\n---\nShared'),
    },
  }
  await sync({
    home,
    repositoryRoot,
    targetId: 'pi',
    kinds: ['skill'],
    resources: [skill],
  })
  expect(
    await readFile(join(home, '.agents/skills/review/SKILL.md'), 'utf8'),
  ).toContain('Shared')
})

it('allows skill distribution when the separate plugin registry is unreadable', async () => {
  await mkdir(join(home, '.codex'), { recursive: true })
  await writeFile(join(home, '.codex/config.toml'), '[incomplete')
  await installSkill(join(home, '.agents/skills'), 'local')
  const standaloneSkill = await installSkill(join(home, 'tmp-src'), 'review')
  const options: SyncOptions = {
    home,
    targetId: 'codex',
    kinds: ['skill'],
    resources: [standaloneSkill],
  }
  const plan = await sync({
    ...options,
    cleanShared: true,
    cleanDuplicates: true,
  })
  expect(plan.warnings.join(' ')).toContain('已跳过散装 Skill 清理')
  expect(
    await readFile(join(home, '.agents/skills/local/SKILL.md'), 'utf8'),
  ).toContain('Check')
  expect(
    await readFile(join(home, '.agents/skills/review/SKILL.md'), 'utf8'),
  ).toContain('Check')
  expect(await readFile(join(home, '.codex/config.toml'), 'utf8')).toBe(
    '[incomplete',
  )
})

it.each([{ kinds: ['skill'] }, { kinds: ['plugin', 'skill'] }] as const)(
  'keeps loose Skills when Pi cannot read a registered package during $kinds sync',
  async ({ kinds }) => {
    const root = join(home, '.pi/agent')
    const skills = join(home, '.agents/skills')
    await installSkill(skills, 'local')
    await installSkill(join(root, 'skills'), 'review')
    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({ packages: ['./missing-kit'] }),
    )
    const plan = await sync({
      home,
      targetId: 'pi',
      kinds: [...kinds],
      resources: [await installSkill(join(home, 'tmp-src'), 'review')],
      cleanDuplicates: true,
      cleanShared: true,
    })
    expect(plan.changes.map((change) => change.action)).not.toContain('delete')
    expect(plan.warnings.join(' ')).toContain('missing-kit')
    expect(plan.warnings.join(' ')).toContain('已跳过散装 Skill 清理')
    expect(
      await readFile(join(root, 'skills/review/SKILL.md'), 'utf8'),
    ).toContain('Check')
    for (const id of ['local', 'review']) {
      expect(await readFile(join(skills, id, 'SKILL.md'), 'utf8')).toContain(
        'Check',
      )
    }
  },
)

async function installSkill(directory: string, id: string) {
  const text = `---\nname: ${id}\ndescription: Review\n---\nCheck\n`
  const path = join(directory, id)
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'SKILL.md'), text)
  return {
    kind: 'skill' as const,
    id,
    name: id,
    files: { 'SKILL.md': bytes(text) },
  }
}

it('requires explicit cleanup via prune --clean-shared for an untracked shared skill read by another detected platform', async () => {
  await installFixtureAgents(home, 'codex')
  const pool = join(home, '.agents/skills')
  await installSkill(pool, 'manual')
  const options: SyncOptions = {
    home,
    targetId: 'cursor',
    kinds: ['skill'],
    resources: [],
  }
  const kept = await sync(options)
  expect(kept.changes).toEqual([])
  expect(kept.untracked).toContainEqual(
    expect.objectContaining({
      kind: 'skill',
      key: 'skill:manual',
      shared: true,
    }),
  )
  expect(await readFile(join(pool, 'manual/SKILL.md'), 'utf8')).toContain(
    'Check',
  )
  const pruned = await previewPrune({
    home,
    targetIds: ['cursor'],
    kinds: ['skill'],
    resources: [],
    cleanShared: true,
  })
  expect(pruned.items).toContainEqual(
    expect.objectContaining({ kind: 'skill', key: 'skill:manual', shared: true }),
  )
  await applyPrune({
    home,
    targetIds: ['cursor'],
    kinds: ['skill'],
    resources: [],
    cleanShared: true,
    revision: pruned.revision,
  })
  await expect(readFile(join(pool, 'manual/SKILL.md'))).rejects.toHaveProperty(
    'code',
    'ENOENT',
  )
})

it.each(['same', 'symlink'])(
  'keeps the sole shared skill when the private path is %s',
  async (alias) => {
    const repositoryRoot = join(home, 'repo')
    const pool = join(home, '.agents/skills')
    const skill = await installSkill(pool, 'review')
    const skills = alias === 'same' ? pool : join(home, 'alias')
    if (alias === 'symlink') await symlink(pool, skills, 'dir')
    await saveExternalAdapter(repositoryRoot, {
      id: 'ext',
      name: 'Ext',
      root: home,
      usesSharedSkills: true,
      skills,
    })
    if (alias === 'same') {
      const targets = await resolveTargets({ home, repositoryRoot })
      expect(targets.find((t) => t.id === 'ext')?.privateSkills).toBeUndefined()
    }
    const plan = await sync({
      home,
      repositoryRoot,
      targetId: 'ext',
      kinds: ['skill'],
      resources: [skill],
      cleanDuplicates: true,
    })
    expect(plan.changes).toEqual([])
    expect(await readFile(join(pool, 'review/SKILL.md'), 'utf8')).toContain(
      'Check',
    )
  },
)

it.each(['skill', 'plugin'] as const)(
  'limits duplicate cleanup to the selected %s and its components',
  async (kind) => {
    const repositoryRoot = join(home, 'repo')
    const pool = join(home, '.agents/skills')
    const privateSkills = join(home, '.ext/skills')
    await saveExternalAdapter(repositoryRoot, {
      id: 'ext',
      name: 'Ext',
      root: '~/.ext',
      usesSharedSkills: true,
    })
    await installSkill(pool, 'keep')
    await installSkill(privateSkills, 'keep')
    const selected = await installSkill(privateSkills, 'review')
    const resource = kind === 'plugin' ? docsPlugin() : selected
    const plan = await sync({
      home,
      repositoryRoot,
      targetId: 'ext',
      kinds: [kind],
      keys: [kind + ':' + resource.id],
      resources: [resource],
      cleanDuplicates: true,
    })
    expect(
      plan.changes.filter((c) => c.action === 'delete').map((c) => c.path),
    ).toEqual([join(privateSkills, 'review')])
    expect(
      await readFile(join(privateSkills, 'keep/SKILL.md'), 'utf8'),
    ).toContain('Check')
    expect(await readFile(join(pool, 'review/SKILL.md'), 'utf8')).toContain(
      'review',
    )
  },
)
