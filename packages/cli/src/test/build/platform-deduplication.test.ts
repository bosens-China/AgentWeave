import { buildPluginProject } from '@agentweave/core'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readTree } from '../../adapters/files.js'
import { scanTargets } from '../../adapters/index.js'
import { discoverResources } from '../../central/plugin/plugin-discover.js'
import { installFixtureAgents } from '../installed-fixture.js'
import { makeTempDir } from './fixture.js'

describe('core build CLI, zero-code pluginSpec adapters, and CI discovery dedup', () => {
  it('deduplicates cross-platform built plugins across cursor and antigravity without false conflicts, while detecting real edits', async () => {
    const dir = await makeTempDir()
    const repoSrc = join(dir, 'plugin-src')
    const home = join(dir, 'home')
    const storeRoot = join(dir, 'store')
    await mkdir(join(repoSrc, 'agentweave/skills/commit'), { recursive: true })
    await installFixtureAgents(home, 'cursor', 'antigravity')
    await mkdir(join(home, '.cursor/plugins/local'), { recursive: true })
    await mkdir(join(home, '.gemini/config/plugins'), { recursive: true })

    await writeFile(join(repoSrc, 'LICENSE'), 'MIT License\n')
    await writeFile(
      join(repoSrc, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'yliu-skills',
        version: '0.3.0',
        displayName: 'Yliu Skills',
        description: 'Reusable workflows',
        license: 'MIT',
        keywords: ['workflow'],
        suggestedPrompts: ['Commit changes'],
      }),
    )
    await writeFile(
      join(repoSrc, 'agentweave/skills/commit/SKILL.md'),
      '---\nname: commit\ndescription: Commit cleanly\n---\n\nCommit.\n',
    )
    await writeFile(
      join(repoSrc, 'agentweave.config.ts'),
      `export default { copy: ['LICENSE'] }\n`,
    )

    await buildPluginProject({
      from: repoSrc,
      targets: ['cursor', 'antigravity'],
    })

    // Copy built outputs into cursor & antigravity global plugin dirs (same as @agentweave/install)
    const { cp } = await import('node:fs/promises')
    await cp(
      join(repoSrc, 'cursor/yliu-skills'),
      join(home, '.cursor/plugins/local/yliu-skills'),
      { recursive: true },
    )
    await cp(
      join(repoSrc, 'antigravity/yliu-skills'),
      join(home, '.gemini/config/plugins/yliu-skills'),
      { recursive: true },
    )

    // Discovering the repo with root agentweave-build.json skips compiled copies and keeps canonical agentweave/
    const repoTree = await readTree(repoSrc, { maxFiles: Infinity })
    const discovered = discoverResources(
      repoTree.files,
      repoTree.modes ?? {},
      'plugin-src',
    )
    expect(
      discovered.filter((r) => r.kind === 'plugin').map((r) => r.id),
    ).toEqual(['yliu-skills'])

    const scanned = await scanTargets({
      home,
      repositoryRoot: storeRoot,
      targetIds: ['cursor', 'antigravity'],
    })
    const pluginCandidates = scanned.candidates.filter(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'yliu-skills',
    )
    expect(pluginCandidates).toHaveLength(1)
    expect(pluginCandidates[0].readers).toEqual(['cursor', 'antigravity'])

    // Editing a skill on antigravity must break equivalence and surface both versions
    await writeFile(
      join(home, '.gemini/config/plugins/yliu-skills/skills/commit/SKILL.md'),
      '---\nname: commit\ndescription: Commit cleanly\n---\n\nModified locally.\n',
    )
    const afterEdit = await scanTargets({
      home,
      repositoryRoot: storeRoot,
      targetIds: ['cursor', 'antigravity'],
    })
    const editedPlugins = afterEdit.candidates.filter(
      (c) => c.resource.kind === 'plugin' && c.resource.id === 'yliu-skills',
    )
    expect(editedPlugins).toHaveLength(2)
  })
})
