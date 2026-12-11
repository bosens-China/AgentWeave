import { buildPluginProject, packBuildArtifacts } from '@agentweave/core'
import { cp, mkdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runInstallerCli } from '../index.js'
import { makeTempDir } from './installer-fixture.js'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

describe('AgentWeave repo self-bootstrap', () => {
  it('builds, packs, installs, and uninstalls the repo plugin directly from workspace source', async () => {
    const temp = await makeTempDir('agentweave-self-bootstrap-')
    const repoCopy = join(temp, 'repo')
    const home = join(temp, 'home')

    const pluginPkg = JSON.parse(
      await readFile(join(REPO_ROOT, 'agentweave/plugin.json'), 'utf8'),
    ) as { version: string }

    await cp(join(REPO_ROOT, 'agentweave'), join(repoCopy, 'agentweave'), {
      recursive: true,
    })
    await cp(
      join(REPO_ROOT, 'agentweave.config.ts'),
      join(repoCopy, 'agentweave.config.ts'),
    )
    await cp(join(REPO_ROOT, 'LICENSE'), join(repoCopy, 'LICENSE'))
    await mkdir(join(repoCopy, 'apps/web/public'), { recursive: true })
    await cp(
      join(REPO_ROOT, 'apps/web/public/favicon.svg'),
      join(repoCopy, 'apps/web/public/favicon.svg'),
    )

    const manifest = await buildPluginProject({ from: repoCopy })
    expect(manifest.pluginName).toBe('agentweave')
    expect(manifest.pluginVersion).toBe(pluginPkg.version)
    expect(manifest.targets.map((item) => item.targetId)).toEqual([
      'codex',
      'claude',
      'cursor',
      'antigravity',
      'pi',
    ])
    for (const target of manifest.targets) {
      expect(target.warnings).toEqual([])
      expect(target.install?.supported).toBe(true)
    }

    const archivePath = join(temp, 'agentweave-dist.tar.gz')
    const packed = await packBuildArtifacts({
      from: join(repoCopy, manifest.outDir),
      outFile: archivePath,
    })
    expect(packed.files).toBeGreaterThan(0)

    await runInstallerCli({
      argv: [archivePath, '-t', 'cursor,antigravity,pi', '-y'],
      home,
      log: () => {},
    })

    const installedDirs = [
      join(home, '.cursor/plugins/local/agentweave'),
      join(home, '.gemini/config/plugins/agentweave'),
      join(home, '.pi/agent/agentweave-packages/agentweave'),
    ]
    for (const dir of installedDirs) {
      expect(await exists(join(dir, 'logo.svg'))).toBe(true)
      expect(await exists(join(dir, 'version.txt'))).toBe(false)
      expect(await exists(join(dir, 'CHANGELOG.md'))).toBe(false)
      expect(await exists(join(dir, 'skills/agentweave-core/SKILL.md'))).toBe(
        true,
      )
      expect(await exists(join(dir, 'skills/agentweave-cli/SKILL.md'))).toBe(
        true,
      )
    }
    const agyManifest = JSON.parse(
      await readFile(
        join(home, '.gemini/config/plugins/agentweave/plugin.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    expect(agyManifest.displayName).toBe('AgentWeave')
    expect(agyManifest.logo).toBe('./logo.svg')
    expect(agyManifest.repository).toBe(
      'https://github.com/bosens-China/AgentWeave',
    )
    expect(Array.isArray(agyManifest.suggestedPrompts)).toBe(true)

    await runInstallerCli({
      argv: ['uninstall', 'agentweave', '-t', 'cursor,antigravity,pi', '-y'],
      home,
      log: () => {},
    })
    for (const dir of installedDirs) {
      expect(await exists(dir)).toBe(false)
    }
  })
})
