import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILD_MANIFEST_FILE,
  buildPluginProject,
  defineAdapter,
  runCoreCli,
} from '../index.js'
import { makeTempDir } from './core-fixture.js'

describe('@agentweave/core', () => {
  it('defaults to root output, cleans up stale targets & marketplaces on rebuild, and rolls back cleanly on mid-build failure', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'agentweave/skills/demo'), { recursive: true })
    await writeFile(join(dir, 'README.md'), '# Keep me\n')
    await writeFile(
      join(dir, 'agentweave/plugin.json'),
      JSON.stringify({
        name: 'atomic-kit',
        version: '1.0.0',
        description: 'v1',
      }),
    )
    await writeFile(
      join(dir, 'agentweave/skills/demo/SKILL.md'),
      '---\nname: demo\ndescription: Demo\n---\n\nv1 body\n',
    )

    // 1. Default build outputs directly to repo root (`.`) with root marketplaces & integrity digests
    const first = await buildPluginProject({ from: dir })
    expect(first.outDir).toBe('.')
    expect(first.marketplace).toBe(true)
    expect(first.targets.every((t) => t.integrity?.startsWith('sha256-'))).toBe(
      true,
    )
    expect(
      await readFile(join(dir, 'codex/atomic-kit/plugin.json'), 'utf8'),
    ).toContain('"version": "1.0.0"')
    expect(
      await readFile(join(dir, '.agents/plugins/marketplace.json'), 'utf8'),
    ).toContain('./codex/atomic-kit')
    expect(
      await readFile(join(dir, '.claude-plugin/marketplace.json'), 'utf8'),
    ).toContain('./claude/atomic-kit')

    // 2. Rebuild into same root with ONLY codex -> stale claude/cursor/antigravity dirs & marketplaces removed, user README kept
    const shrunk = await buildPluginProject({
      from: dir,
      targets: ['codex'],
    })
    expect(shrunk.targets.map((t) => t.targetId)).toEqual(['codex'])
    expect(shrunk.marketplace).toBe(true)
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# Keep me\n')
    expect(
      await readFile(join(dir, 'codex/atomic-kit/plugin.json'), 'utf8'),
    ).toContain('"version": "1.0.0"')
    await expect(stat(join(dir, 'claude'))).rejects.toThrow()
    await expect(stat(join(dir, 'cursor'))).rejects.toThrow()
    await expect(stat(join(dir, 'antigravity'))).rejects.toThrow()
    await expect(stat(join(dir, '.claude-plugin'))).rejects.toThrow()
    await expect(stat(join(dir, '.cursor-plugin'))).rejects.toThrow()
    expect(
      await readFile(join(dir, '.agents/plugins/marketplace.json'), 'utf8'),
    ).toContain('./codex/atomic-kit')

    // 2b. CLI --no-marketplace explicitly turns off root marketplace and cleans up previous files
    await runCoreCli(['build', dir, '-t', 'codex', '--no-marketplace'], {
      log: () => {},
    })
    await expect(
      stat(join(dir, '.agents/plugins/marketplace.json')),
    ).rejects.toThrow()

    // 3. Dedicated outDir (`dist`) disables marketplace by default, cleans stale targets, and is atomic on mid-build failure
    await mkdir(join(dir, 'dist'), { recursive: true })
    await writeFile(join(dir, 'dist/unrelated.txt'), 'other build output')
    const distFirst = await buildPluginProject({
      from: dir,
      outDir: 'dist',
      targets: ['codex', 'cursor'],
      pluginVersion: '1.0.0',
    })
    expect(distFirst.marketplace).toBeUndefined()
    await expect(
      stat(join(dir, 'dist/.agents/plugins/marketplace.json')),
    ).rejects.toThrow()
    await buildPluginProject({
      from: dir,
      outDir: 'dist',
      targets: ['codex'],
      pluginVersion: '1.1.0',
    })
    await expect(stat(join(dir, 'dist/cursor'))).rejects.toThrow()
    expect(await readFile(join(dir, 'dist/unrelated.txt'), 'utf8')).toBe(
      'other build output',
    )

    // 4. Mid-build failure (target #2 throws) must NOT mutate target #1 or manifest (both root & dist)
    const failingAdapter = defineAdapter({
      id: 'broken',
      name: 'Broken',
      compile() {
        throw new Error('simulated compile crash')
      },
    })
    await expect(
      buildPluginProject({
        from: dir,
        targets: ['codex', 'broken'],
        pluginVersion: '2.0.0',
        extraAdapters: [failingAdapter],
      }),
    ).rejects.toThrow('simulated compile crash')
    // Root codex stayed at 1.0.0 (not half-updated to 2.0.0!)
    const rootCodexAfterCrash = JSON.parse(
      await readFile(join(dir, 'codex/atomic-kit/plugin.json'), 'utf8'),
    )
    expect(rootCodexAfterCrash.version).toBe('1.0.0')
    const rootManifestAfterCrash = JSON.parse(
      await readFile(join(dir, BUILD_MANIFEST_FILE), 'utf8'),
    )
    expect(rootManifestAfterCrash.pluginVersion).toBe('1.0.0')

    await expect(
      buildPluginProject({
        from: dir,
        outDir: 'dist',
        targets: ['codex', 'broken'],
        pluginVersion: '2.0.0',
        extraAdapters: [failingAdapter],
      }),
    ).rejects.toThrow('simulated compile crash')
    const distCodexAfterCrash = JSON.parse(
      await readFile(join(dir, 'dist/codex/atomic-kit/plugin.json'), 'utf8'),
    )
    expect(distCodexAfterCrash.version).toBe('1.1.0')
  })

  it('preserves an existing marketplace on the first root build', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'agentweave/skills/demo'), { recursive: true })
    await mkdir(join(dir, '.claude-plugin'))
    await writeFile(
      join(dir, 'agentweave/plugin.json'),
      JSON.stringify({ name: 'demo' }),
    )
    await writeFile(
      join(dir, 'agentweave/skills/demo/SKILL.md'),
      '---\nname: demo\ndescription: Demo\n---\n\nDemo skill\n',
    )
    const marketplace = join(dir, '.claude-plugin/marketplace.json')
    const original = '{"name":"handwritten","plugins":[]}'
    await writeFile(marketplace, original)
    await expect(
      buildPluginProject({ from: dir, targets: ['claude'] }),
    ).rejects.toThrow(/\.claude-plugin[\\/]marketplace\.json/u)
    expect(await readFile(marketplace, 'utf8')).toBe(original)
    await expect(stat(join(dir, BUILD_MANIFEST_FILE))).rejects.toThrow()
  })
})
