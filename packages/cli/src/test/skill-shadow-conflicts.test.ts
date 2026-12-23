import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeBase64 as b64, encodeJson } from '@agentweave/core'
import { pluginFromFiles } from '../central/plugin/plugin.js'
import { createService } from '../service/index.js'
import { runCli } from '../cli-runner.js'
import { installFixtureAgents } from './installed-fixture.js'

const skillDoc = (body: string) =>
  `---\nname: review\ndescription: Review diff\n---\n${body}\n`

let home: string
let root: string
let service: ReturnType<typeof createService>

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-skill-shadow-'))
  root = join(home, 'AgentWeave')
  await installFixtureAgents(home, 'cursor', 'codex')
  service = createService({ home, root })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

async function savePlugin(body = 'Plugin v1') {
  const plugin = pluginFromFiles(
    {
      '.cursor-plugin/plugin.json': encodeJson({ name: 'review-kit' }),
      'skills/review/SKILL.md': b64(skillDoc(body)),
    },
    {},
    'cursor',
    true,
  )!
  await service.run('save-resource', { resource: plugin })
  return plugin
}

describe('plugin skill vs loose skill shadow conflicts', () => {
  it('detects privateSkills conflict, keeps by default, and cleans when cleanDuplicates is enabled', async () => {
    await savePlugin('Plugin v1')
    const privateDir = join(home, '.cursor/skills/review')
    await mkdir(privateDir, { recursive: true })
    await writeFile(join(privateDir, 'SKILL.md'), skillDoc('Local older copy'))

    const preview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
    })
    expect(preview.skillConflicts).toEqual([
      expect.objectContaining({
        skillId: 'review',
        skillName: 'review',
        pluginName: 'review-kit',
        targetId: 'cursor',
        targetName: 'Cursor',
        shadowedByPath: privateDir,
        sameContent: false,
        isSymlink: false,
      }),
    ])
    expect(preview.warnings.join('\n')).toContain(privateDir)
    expect(preview.warnings.join('\n')).toContain('内容不同')
    expect(preview.warnings.join('\n')).toContain('默认保留')
    expect(preview.changes.some((c) => c.path === privateDir)).toBe(false)

    // With cleanDuplicates: true, private duplicate is scheduled for deletion
    const cleanupPreview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      cleanDuplicates: true,
    })
    expect(cleanupPreview.changes).toContainEqual(
      expect.objectContaining({
        action: 'delete',
        kind: 'skill',
        path: privateDir,
      }),
    )
    await service.run('apply-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      cleanDuplicates: true,
      revision: cleanupPreview.revision,
    })
    await expect(readFile(join(privateDir, 'SKILL.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    // Installed plugin skill remains intact
    expect(
      await readFile(
        join(home, '.cursor/plugins/local/review-kit/skills/review/SKILL.md'),
        'utf8',
      ),
    ).toContain('Plugin v1')
  })

  it('reports symlink target and only unlinks symlink when cleanDuplicates is true', async () => {
    await savePlugin('Same content')
    const externalTarget = join(home, 'external-skills/review')
    await mkdir(externalTarget, { recursive: true })
    await writeFile(join(externalTarget, 'SKILL.md'), skillDoc('Same content'))
    const privateSkillsRoot = join(home, '.cursor/skills')
    await mkdir(privateSkillsRoot, { recursive: true })
    const privateLink = join(privateSkillsRoot, 'review')
    await symlink(externalTarget, privateLink)

    const preview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
    })
    expect(preview.skillConflicts).toEqual([
      expect.objectContaining({
        skillId: 'review',
        pluginName: 'review-kit',
        shadowedByPath: privateLink,
        sameContent: true,
        isSymlink: true,
      }),
    ])
    expect(preview.skillConflicts?.[0]?.symlinkTarget).toBeTruthy()
    expect(preview.warnings.join('\n')).toContain('内容一致')
    expect(preview.warnings.join('\n')).toContain('外部软链接')

    const cleanPreview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      cleanDuplicates: true,
    })
    await service.run('apply-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      cleanDuplicates: true,
      revision: cleanPreview.revision,
    })
    // Symlink removed, external target untouched
    await expect(readFile(join(privateLink, 'SKILL.md'))).rejects.toMatchObject(
      { code: 'ENOENT' },
    )
    expect(await readFile(join(externalTarget, 'SKILL.md'), 'utf8')).toContain(
      'Same content',
    )
  })

  it('never deletes shared pool ~/.agents/skills copy even when cleanDuplicates is true', async () => {
    await savePlugin('Plugin v1')
    const sharedDir = join(home, '.agents/skills/review')
    await mkdir(sharedDir, { recursive: true })
    await writeFile(join(sharedDir, 'SKILL.md'), skillDoc('Shared copy'))

    const preview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      cleanDuplicates: true,
    })
    expect(preview.skillConflicts).toEqual([
      expect.objectContaining({
        skillId: 'review',
        pluginName: 'review-kit',
        shadowedByPath: sharedDir,
        sameContent: false,
      }),
    ])
    expect(
      preview.changes.some(
        (c) => c.action === 'delete' && c.path === sharedDir,
      ),
    ).toBe(false)
    expect(await readFile(join(sharedDir, 'SKILL.md'), 'utf8')).toContain(
      'Shared copy',
    )
  })

  it('detects conflicts against already-installed plugins during skill-only sync and displays them in CLI', async () => {
    await savePlugin('Installed plugin skill')
    const installPlan = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
    })
    await service.run('apply-sync', {
      targetId: 'cursor',
      kinds: ['plugin'],
      revision: installPlan.revision,
    })

    // Create a loose private skill after plugin is installed
    const privateDir = join(home, '.cursor/skills/review')
    await mkdir(privateDir, { recursive: true })
    await writeFile(join(privateDir, 'SKILL.md'), skillDoc('Loose copy'))

    const humanOut: string[] = []
    await runCli({
      args: ['--root', root, 'sync', 'cursor', 'skill'],
      home,
      isTTY: false,
      write: (line) => humanOut.push(line),
      writeStderr: () => {},
    })
    const humanText = humanOut.join('\n')
    expect(humanText).toContain('Skill 撞名冲突')
    expect(humanText).toContain('review-kit')
    expect(humanText).toContain('--clean-duplicates')

    const jsonOut: string[] = []
    await runCli({
      args: ['--root', root, 'sync', 'cursor', 'skill', '--json'],
      home,
      isTTY: false,
      write: (line) => jsonOut.push(line),
      writeStderr: () => {},
    })
    const parsed = JSON.parse(jsonOut.join('\n'))
    expect(parsed.skillConflicts).toEqual([
      expect.objectContaining({
        skillId: 'review',
        pluginName: 'review-kit',
        shadowedByPath: privateDir,
      }),
    ])
  })
})
