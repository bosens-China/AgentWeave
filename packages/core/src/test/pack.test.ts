import { BUILD_MANIFEST_FILE, RELEASE_BUNDLE_FILE } from '@agentweave/protocol'
import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  readFile,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { buildPluginProject, packBuildArtifacts, runCoreCli } from '../index.js'
import { makeTempDir } from './core-fixture.js'

const exec = promisify(execFile)

async function createSamplePluginRepo(repo: string, outDir = 'dist') {
  await mkdir(join(repo, 'agentweave/skills/audit/scripts'), {
    recursive: true,
  })
  await mkdir(join(repo, 'agentweave/skills/audit/references'), {
    recursive: true,
  })
  await writeFile(
    join(repo, 'agentweave.config.ts'),
    `export default { outDir: ${JSON.stringify(outDir)}, targets: ['cursor', 'claude', 'antigravity'] }\n`,
  )
  await writeFile(
    join(repo, 'agentweave/plugin.json'),
    JSON.stringify({
      name: 'pack-demo',
      version: '1.0.0',
      description: 'Pack test plugin',
    }),
  )
  await writeFile(
    join(repo, 'agentweave/skills/audit/SKILL.md'),
    '---\nname: audit\ndescription: Run audit\n---\n\nRun script.\n',
  )
  const binPath = join(repo, 'agentweave/skills/audit/scripts/run-tool')
  await writeFile(binPath, '#!/bin/sh\necho hi\n')
  if (process.platform !== 'win32') {
    await chmod(binPath, 0o755)
  }
  // Long UTF-8 filename (> 100 bytes) to exercise PAX extended header encoding
  await writeFile(
    join(
      repo,
      'agentweave/skills/audit/references/这是一个非常长非常长的中文参考文档名称用来测试超过一百字节的PAX扩展头部编码是否完全兼容标准工具.md',
    ),
    '# 中文文档\n',
  )
  await writeFile(join(repo, 'README.md'), '# Unrelated repo readme\n')
}

describe('@agentweave/core release archive packing', () => {
  it('packs built artifacts via `build --pack` to repo root without polluting dist/', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo, 'dist')

    const logs: string[] = []
    await runCoreCli(['build', '.', '--pack', '--json'], {
      cwd: repo,
      log: (line) => logs.push(line),
    })

    const output = JSON.parse(logs.join('\n'))
    const expectedArchive = join(repo, RELEASE_BUNDLE_FILE)
    expect(output.pack.archivePath).toBe(expectedArchive)
    expect(output.pack.files).toBeGreaterThan(5)
    expect(output.pack.bytes).toBeGreaterThan(0)
    expect(output.pack.sha256).toMatch(/^[a-f0-9]{64}$/u)

    // Default output is sibling of dist/, never inside dist/
    await expect(
      stat(join(repo, 'dist', RELEASE_BUNDLE_FILE)),
    ).rejects.toThrow()
    expect((await stat(expectedArchive)).isFile()).toBe(true)

    // System tar can list and extract the generated archive (POSIX standard check)
    const extractDir = join(dir, 'extracted')
    await mkdir(extractDir, { recursive: true })
    await exec('tar', ['-xzf', expectedArchive, '-C', extractDir])

    const extractedManifest = JSON.parse(
      await readFile(join(extractDir, BUILD_MANIFEST_FILE), 'utf8'),
    )
    expect(extractedManifest.pluginName).toBe('pack-demo')

    // Hidden plugin manifest directories are preserved
    expect(
      (
        await stat(
          join(extractDir, 'claude/pack-demo/.claude-plugin/plugin.json'),
        )
      ).isFile(),
    ).toBe(true)
    expect(
      (
        await stat(
          join(extractDir, 'cursor/pack-demo/.cursor-plugin/plugin.json'),
        )
      ).isFile(),
    ).toBe(true)

    // Long UTF-8 filename preserved cleanly
    expect(
      await readFile(
        join(
          extractDir,
          'antigravity/pack-demo/skills/audit/references/这是一个非常长非常长的中文参考文档名称用来测试超过一百字节的PAX扩展头部编码是否完全兼容标准工具.md',
        ),
        'utf8',
      ),
    ).toBe('# 中文文档\n')

    // Executable bit preserved on POSIX platforms
    if (process.platform !== 'win32') {
      const binStat = await stat(
        join(extractDir, 'cursor/pack-demo/skills/audit/scripts/run-tool'),
      )
      expect(binStat.mode & 0o111).not.toBe(0)
    }

    // Source files & unrelated README are never included in the archive
    await expect(stat(join(extractDir, 'agentweave'))).rejects.toThrow()
    await expect(stat(join(extractDir, 'README.md'))).rejects.toThrow()
  })

  it('packs only declared build outputs even when outDir is repo root (.)', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo, '.')

    await buildPluginProject({ from: repo })
    const packed = await packBuildArtifacts({
      from: repo,
      outFile: join(dir, 'root-build.agentweave.tar.gz'),
    })

    const extractDir = join(dir, 'extracted')
    await mkdir(extractDir, { recursive: true })
    await exec('tar', ['-xzf', packed.archivePath, '-C', extractDir])

    expect((await stat(join(extractDir, BUILD_MANIFEST_FILE))).isFile()).toBe(
      true,
    )
    expect(
      (await stat(join(extractDir, 'cursor/pack-demo'))).isDirectory(),
    ).toBe(true)
    // Unrelated files in repo root must NOT leak into archive
    await expect(stat(join(extractDir, 'README.md'))).rejects.toThrow()
    await expect(stat(join(extractDir, 'agentweave'))).rejects.toThrow()
    await expect(
      stat(join(extractDir, 'agentweave.config.ts')),
    ).rejects.toThrow()
  })

  it('supports standalone `pack` CLI subcommand and fails on tampered outputs or symlinks', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo, 'dist')
    await buildPluginProject({ from: repo })

    const logs: string[] = []
    const customOut = join(dir, 'custom.agentweave.tar.gz')
    await runCoreCli(['pack', './dist', '--out', customOut, '--json'], {
      cwd: repo,
      log: (line) => logs.push(line),
    })
    const packedJson = JSON.parse(logs.join('\n'))
    expect(packedJson.archivePath).toBe(customOut)
    expect(packedJson.pluginName).toBe('pack-demo')

    // Tamper with a built file -> integrity check must reject packing
    await writeFile(
      join(repo, 'dist/cursor/pack-demo/skills/audit/SKILL.md'),
      'tampered\n',
    )
    await expect(
      packBuildArtifacts({ from: join(repo, 'dist') }),
    ).rejects.toThrow('完整性校验失败')

    // Rebuild cleanly, then inject a symlink -> must reject symlink
    if (process.platform !== 'win32') {
      await buildPluginProject({ from: repo })
      await symlink(
        join(repo, 'README.md'),
        join(repo, 'dist/cursor/pack-demo/evil-link'),
      )
      await expect(
        packBuildArtifacts({ from: join(repo, 'dist') }),
      ).rejects.toThrow('符号链接')
    }
  })
})
