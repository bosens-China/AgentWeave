import {
  ARCHIVE_BLOBS_DIR,
  ARCHIVE_INDEX_FILE,
  BUILD_MANIFEST_FILE,
  DEDUPED_ARCHIVE_MANIFEST_VERSION,
  RELEASE_BUNDLE_FILE,
} from '@agentweave/protocol'
import { parseTarGzBuffer } from '@agentweave/protocol/node'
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
    expect(output.pack.deduplicated.uniqueBlobs).toBeGreaterThan(0)
    expect(output.pack.deduplicated.dedupedFiles).toBeGreaterThan(
      output.pack.deduplicated.uniqueBlobs,
    )
    expect(output.pack.deduplicated.savedRawBytes).toBeGreaterThan(0)

    // Default output is sibling of dist/, never inside dist/
    await expect(
      stat(join(repo, 'dist', RELEASE_BUNDLE_FILE)),
    ).rejects.toThrow()
    expect((await stat(expectedArchive)).isFile()).toBe(true)

    // System tar can still list and extract the POSIX archive container
    const extractDir = join(dir, 'extracted')
    await mkdir(extractDir, { recursive: true })
    await exec('tar', ['-xzf', expectedArchive, '-C', extractDir])

    const extractedManifest = JSON.parse(
      await readFile(join(extractDir, BUILD_MANIFEST_FILE), 'utf8'),
    )
    expect(extractedManifest.pluginName).toBe('pack-demo')
    expect(extractedManifest.version).toBe(DEDUPED_ARCHIVE_MANIFEST_VERSION)
    expect((await stat(join(extractDir, ARCHIVE_INDEX_FILE))).isFile()).toBe(
      true,
    )
    expect(
      (await stat(join(extractDir, ARCHIVE_BLOBS_DIR))).isDirectory(),
    ).toBe(true)

    // Protocol parser transparently expands deduplicated entries to logical paths
    const { entries } = await parseTarGzBuffer(await readFile(expectedArchive))
    const byPath = new Map(
      entries.filter((e) => e.type === 'file').map((e) => [e.path, e] as const),
    )

    // Hidden plugin manifest directories are preserved
    expect(byPath.has('claude/pack-demo/.claude-plugin/plugin.json')).toBe(true)
    expect(byPath.has('cursor/pack-demo/.cursor-plugin/plugin.json')).toBe(true)

    // Long UTF-8 filename preserved cleanly
    const longDoc = byPath.get(
      'antigravity/pack-demo/skills/audit/references/这是一个非常长非常长的中文参考文档名称用来测试超过一百字节的PAX扩展头部编码是否完全兼容标准工具.md',
    )
    expect(longDoc?.content.toString('utf8')).toBe('# 中文文档\n')

    // Executable bit preserved on POSIX platforms
    if (process.platform !== 'win32') {
      const binEntry = byPath.get(
        'cursor/pack-demo/skills/audit/scripts/run-tool',
      )
      expect(binEntry).toBeDefined()
      expect((binEntry?.mode ?? 0) & 0o111).not.toBe(0)
    }

    // Source files & unrelated README are never included in the archive
    expect([...byPath.keys()].some((p) => p.startsWith('agentweave/'))).toBe(
      false,
    )
    expect(byPath.has('README.md')).toBe(false)
    expect(byPath.has(ARCHIVE_INDEX_FILE)).toBe(false)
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

    const { entries } = await parseTarGzBuffer(
      await readFile(packed.archivePath),
    )
    const paths = new Set(entries.map((e) => e.path))

    expect(paths.has(BUILD_MANIFEST_FILE)).toBe(true)
    expect([...paths].some((p) => p.startsWith('cursor/pack-demo/'))).toBe(true)
    // Unrelated files in repo root must NOT leak into archive
    expect(paths.has('README.md')).toBe(false)
    expect([...paths].some((p) => p.startsWith('agentweave/'))).toBe(false)
    expect(paths.has('agentweave.config.ts')).toBe(false)
  })

  it('dramatically reduces archive size across targets via content deduplication while matching plain tar output byte-for-byte', async () => {
    const dir = await makeTempDir()
    const repo = join(dir, 'repo')
    await createSamplePluginRepo(repo, 'dist')
    await writeFile(
      join(repo, 'agentweave.config.ts'),
      `export default { outDir: 'dist', targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'] }\n`,
    )
    // Deterministic incompressible 256 KiB binary payload so gzip cannot deduplicate across >32 KiB distances
    const payload = Buffer.alloc(256 * 1024)
    let state = 0x12345678
    for (let i = 0; i < payload.length; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      payload[i] = (state >>> 24) & 0xff
    }
    await writeFile(
      join(repo, 'agentweave/skills/audit/references/payload.bin'),
      payload,
    )

    await buildPluginProject({ from: repo })
    const deduped = await packBuildArtifacts({
      from: join(repo, 'dist'),
      outFile: join(dir, 'deduped.agentweave.tar.gz'),
    })
    const plain = await packBuildArtifacts({
      from: join(repo, 'dist'),
      outFile: join(dir, 'plain.agentweave.tar.gz'),
      dedupe: false,
    })

    expect(deduped.deduplicated?.savedRawBytes).toBeGreaterThanOrEqual(
      payload.length * 5,
    )
    expect(deduped.bytes).toBeLessThan(plain.bytes / 4)
    expect(deduped.files).toBe(plain.files)

    // System tar still verifies PAX long UTF-8 headers on plain tar.gz
    const plainExtractDir = join(dir, 'plain-extracted')
    await mkdir(plainExtractDir, { recursive: true })
    await exec('tar', ['-xzf', plain.archivePath, '-C', plainExtractDir])
    expect(
      await readFile(
        join(
          plainExtractDir,
          'antigravity/pack-demo/skills/audit/references/这是一个非常长非常长的中文参考文档名称用来测试超过一百字节的PAX扩展头部编码是否完全兼容标准工具.md',
        ),
        'utf8',
      ),
    ).toBe('# 中文文档\n')

    // Parsed logical trees from deduped vs plain archives match identically (except manifest version)
    const parsedDeduped = await parseTarGzBuffer(
      await readFile(deduped.archivePath),
    )
    const parsedPlain = await parseTarGzBuffer(
      await readFile(plain.archivePath),
    )
    const mapEntries = (
      list: Awaited<ReturnType<typeof parseTarGzBuffer>>['entries'],
    ) =>
      new Map(
        list
          .filter(
            (e): e is Extract<(typeof list)[number], { type: 'file' }> =>
              e.type === 'file' && e.path !== BUILD_MANIFEST_FILE,
          )
          .map((e) => [e.path, e] as const),
      )

    const dedupedMap = mapEntries(parsedDeduped.entries)
    const plainMap = mapEntries(parsedPlain.entries)
    expect([...dedupedMap.keys()].sort()).toEqual([...plainMap.keys()].sort())
    for (const [filePath, entry] of plainMap.entries()) {
      const other = dedupedMap.get(filePath)
      expect(other?.mode).toBe(entry.mode)
      expect(other?.content.equals(entry.content)).toBe(true)
    }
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
