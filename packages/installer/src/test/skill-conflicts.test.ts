import type { BuildManifest } from '@agentweave/protocol'
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runInstallerCli } from '../cli.js'
import { installFromBuildManifest } from '../execute.js'
import { detectSkillShadowConflicts } from '../skill-conflicts.js'
import { createAndBuildPluginRepo, makeTempDir } from './installer-fixture.js'

describe('@agentweave/install plugin skill vs loose skill shadow conflict detection', () => {
  it('detects shared and private loose skill conflicts with sameContent, isSymlink, and symlinkTarget without deleting files', async () => {
    const dir = await makeTempDir('aw-skill-conflicts-')
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await mkdir(join(home, '.pi/agent'), { recursive: true })

    await createAndBuildPluginRepo(repo)

    // 1. Shared ~/.agents/skills/review with IDENTICAL content
    const sharedReview = join(home, '.agents/skills/review')
    await mkdir(sharedReview, { recursive: true })
    await writeFile(
      join(sharedReview, 'SKILL.md'),
      '---\nname: review\ndescription: Review code\n---\n\nCheck diffs.\n',
    )

    // 2. Cursor private ~/.cursor/skills/review with DIFFERENT content
    const cursorPrivateReview = join(home, '.cursor/skills/review')
    await mkdir(cursorPrivateReview, { recursive: true })
    await writeFile(
      join(cursorPrivateReview, 'SKILL.md'),
      '---\nname: review\ndescription: Local override\n---\n\nOld local review.\n',
    )

    // 3. Pi private flat skill ~/.pi/agent/skills/review.md with DIFFERENT content
    await mkdir(join(home, '.pi/agent/skills'), { recursive: true })
    const piFlatReview = join(home, '.pi/agent/skills/review.md')
    await writeFile(
      piFlatReview,
      '---\nname: review\ndescription: Pi flat skill\n---\n\nFlat version.\n',
    )

    // Human summary run
    const humanLogs: string[] = []
    const result = await runInstallerCli({
      argv: [repo, '-t', 'cursor,pi', '--yes'],
      home,
      interactive: false,
      log: (line) => humanLogs.push(line),
    })

    const cursorRes = result?.results.find((r) => r.targetId === 'cursor')
    expect(cursorRes?.skillConflicts).toHaveLength(2)
    expect(
      cursorRes?.skillConflicts?.find((c) => c.shadowedByPath === sharedReview),
    ).toMatchObject({
      skillId: 'review',
      skillName: 'review',
      pluginName: 'demo-kit',
      targetId: 'cursor',
      targetName: 'Cursor',
      sameContent: true,
      isSymlink: false,
    })
    expect(
      cursorRes?.skillConflicts?.find(
        (c) => c.shadowedByPath === cursorPrivateReview,
      ),
    ).toMatchObject({
      skillId: 'review',
      sameContent: false,
      isSymlink: false,
    })

    const piRes = result?.results.find((r) => r.targetId === 'pi')
    expect(piRes?.skillConflicts).toHaveLength(2)
    expect(
      piRes?.skillConflicts?.find((c) => c.shadowedByPath === piFlatReview),
    ).toMatchObject({
      skillId: 'review',
      targetId: 'pi',
      sameContent: false,
      isSymlink: false,
    })

    // Human summary prints `冲突` lines ONCE per conflict (no duplicate `提示` line for the same conflict)
    const conflictLines = humanLogs.filter((line) => line.includes('冲突'))
    expect(conflictLines).toHaveLength(4)
    expect(
      humanLogs.filter((line) => line.includes('与本机散装目录同名')),
    ).toHaveLength(4)

    // Loose files must remain untouched on disk
    expect(await readFile(join(sharedReview, 'SKILL.md'), 'utf8')).toContain(
      'Check diffs.',
    )
    expect(
      await readFile(join(cursorPrivateReview, 'SKILL.md'), 'utf8'),
    ).toContain('Old local review.')
    expect(await readFile(piFlatReview, 'utf8')).toContain('Flat version.')

    // --json output includes structured skillConflicts
    const jsonLogs: string[] = []
    await runInstallerCli({
      argv: [repo, '-t', 'cursor', '--yes', '--json'],
      home,
      interactive: false,
      log: (line) => jsonLogs.push(line),
    })
    const parsed = JSON.parse(jsonLogs.join('\n')) as {
      results: Array<{
        targetId: string
        skillConflicts?: Array<{ shadowedByPath: string; sameContent: boolean }>
      }>
    }
    expect(parsed.results[0].skillConflicts).toHaveLength(2)
  })

  it.skipIf(process.platform === 'win32')(
    'excludes same realpath symlinks and reports external symlinks with symlinkTarget',
    async () => {
      const dir = await makeTempDir('aw-skill-symlinks-')
      const home = join(dir, 'home')
      const buildDir = join(dir, 'dist')
      const builtDir = join(buildDir, 'cursor/demo-kit')
      await mkdir(join(builtDir, 'skills/review'), { recursive: true })
      await writeFile(
        join(builtDir, 'skills/review/SKILL.md'),
        '---\nname: review\ndescription: Review\n---\nCheck.\n',
      )

      const installedPluginDir = join(home, '.cursor/plugins/local/demo-kit')
      await mkdir(join(installedPluginDir, 'skills/review'), {
        recursive: true,
      })
      await writeFile(
        join(installedPluginDir, 'skills/review/SKILL.md'),
        '---\nname: review\ndescription: Review\n---\nCheck.\n',
      )

      // 1. Symlink in ~/.agents/skills/review pointing to the installed plugin's own skill dir -> same realpath -> NOT a conflict!
      await mkdir(join(home, '.agents/skills'), { recursive: true })
      await symlink(
        join(installedPluginDir, 'skills/review'),
        join(home, '.agents/skills/review'),
        'dir',
      )

      // 2. External symlink in ~/.cursor/skills/review pointing to an external directory -> IS a conflict with isSymlink & symlinkTarget!
      const externalSkill = join(dir, 'external-review')
      await mkdir(externalSkill, { recursive: true })
      await writeFile(
        join(externalSkill, 'SKILL.md'),
        '---\nname: review\ndescription: External\n---\nDifferent.\n',
      )
      await mkdir(join(home, '.cursor/skills'), { recursive: true })
      await symlink(externalSkill, join(home, '.cursor/skills/review'), 'dir')

      const detected = await detectSkillShadowConflicts({
        builtDir,
        targetId: 'cursor',
        targetName: 'Cursor',
        pluginName: 'demo-kit',
        home,
        installedPaths: [installedPluginDir],
      })

      expect(detected.conflicts).toHaveLength(1)
      expect(detected.conflicts[0]).toMatchObject({
        skillId: 'review',
        shadowedByPath: join(home, '.cursor/skills/review'),
        sameContent: false,
        isSymlink: true,
        symlinkTarget: externalSkill,
      })
      expect(detected.warnings[0]).toContain(`软链接 → ${externalSkill}`)
      expect(detected.warnings[0]).toContain('已默认保留未删除')
      // Confirm symlink still exists
      expect(
        (await stat(join(home, '.cursor/skills/review'))).isDirectory(),
      ).toBe(true)
    },
  )

  it('does not flag copy-skills installing directly into ~/.agents/skills as self-conflict', async () => {
    const dir = await makeTempDir('aw-copy-skills-self-')
    const home = join(dir, 'home')
    const buildDir = join(dir, 'dist')
    await mkdir(join(buildDir, 'custom/kit/skills/helper'), { recursive: true })
    await writeFile(
      join(buildDir, 'custom/kit/skills/helper/SKILL.md'),
      '---\nname: helper\ndescription: Helper\n---\nHelp.\n',
    )

    const manifest: BuildManifest = {
      version: 2,
      pluginName: 'kit',
      sourceDir: 'agentweave',
      outDir: 'dist',
      targets: [
        {
          targetId: 'custom',
          pluginName: 'kit',
          dir: 'custom/kit',
          files: 1,
          warnings: [],
          install: {
            targetName: 'Custom',
            method: 'unpack',
            supported: true,
            steps: [
              {
                type: 'copy-skills',
                from: 'skills',
                to: '~/.agents/skills',
              },
            ],
          },
        },
      ],
    }

    const res = await installFromBuildManifest({
      buildDir,
      manifest,
      targets: ['custom'],
      home,
      dryRun: false,
    })

    expect(res.results[0].skillConflicts).toBeUndefined()
    expect(res.results[0].warnings).toEqual([])
  })
})
