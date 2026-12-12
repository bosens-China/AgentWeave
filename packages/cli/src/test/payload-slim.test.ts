import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

const temps: string[] = []
afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

describe('payload slimming and on-demand resource file loading', () => {
  it('omits binary and oversized files from scan/overview while preserving full files on import, read, and single-file save', async () => {
    const home = await mkdtemp(join(tmpdir(), 'aw-slim-test-'))
    temps.push(home)
    await installFixtureAgents(home, 'cursor')

    const pluginDir = join(home, '.cursor/plugins/local/media-kit')
    await mkdir(join(pluginDir, '.cursor-plugin'), { recursive: true })
    await mkdir(join(pluginDir, 'skills/hello'), { recursive: true })
    await mkdir(join(pluginDir, 'assets'), { recursive: true })

    await writeFile(
      join(pluginDir, '.cursor-plugin/plugin.json'),
      JSON.stringify({ name: 'media-kit', version: '1.0.0' }),
    )
    await writeFile(
      join(pluginDir, 'skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Hello skill\n---\n\nSay hello.\n',
    )
    const bigText = 'line-of-docs\n'.repeat(8000) // ~104 KiB (> 64 KiB)
    await writeFile(join(pluginDir, 'assets/large-guide.md'), bigText)
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      Buffer.alloc(200_000, 0x42),
    ])
    await writeFile(join(pluginDir, 'assets/banner.png'), pngBytes)

    const service = createService({ home, root: join(home, 'central') })

    // 1. scan payload strips binary & large files while keeping filePaths/fileCount
    const scan = await service.run('scan')
    const candidate = scan.candidates.find(
      (item) =>
        item.resource.kind === 'plugin' && item.resource.id === 'media-kit',
    )
    expect(candidate).toBeDefined()
    expect(candidate!.resource.fileCount).toBe(4)
    expect(candidate!.resource.filePaths).toEqual([
      '.cursor-plugin/plugin.json',
      'assets/banner.png',
      'assets/large-guide.md',
      'skills/hello/SKILL.md',
    ])
    expect(candidate!.resource.binaryFiles).toEqual(['assets/banner.png'])
    expect(candidate!.resource.files?.['assets/banner.png']).toBeUndefined()
    expect(candidate!.resource.files?.['assets/large-guide.md']).toBeUndefined()
    expect(
      candidate!.resource.files?.['.cursor-plugin/plugin.json'],
    ).toBeDefined()

    // 2. import preserves 100% of files including binary PNG & large text
    await service.run('import', { selections: [{ id: candidate!.id }] })

    // 3. overview strips binary & >64 KiB files from plugin.files
    const overview = await service.run('overview', { checkDrift: false })
    const slimPlugin = overview.resources.find(
      (r) => r.kind === 'plugin' && r.id === 'media-kit',
    )
    expect(slimPlugin).toBeDefined()
    expect(slimPlugin!.fileCount).toBe(4)
    expect(slimPlugin!.binaryFiles).toEqual(['assets/banner.png'])
    expect(slimPlugin!.omittedFiles).toEqual([
      'assets/banner.png',
      'assets/large-guide.md',
    ])
    expect(slimPlugin!.files?.['assets/banner.png']).toBeUndefined()
    expect(slimPlugin!.files?.['assets/large-guide.md']).toBeUndefined()
    expect(slimPlugin!.files?.['skills/hello/SKILL.md']).toBeDefined()

    // 4. read-resource returns complete unslimmed files
    const full = await service.run('read-resource', { key: 'plugin:media-kit' })
    expect(full.resource.files?.['assets/banner.png']).toBe(
      pngBytes.toString('base64'),
    )
    expect(
      Buffer.from(
        full.resource.files!['assets/large-guide.md'],
        'base64',
      ).toString('utf8'),
    ).toBe(bigText)

    // 5. read-resource-file handles binary vs oversized text on demand
    const binFile = await service.run('read-resource-file', {
      key: 'plugin:media-kit',
      path: 'assets/banner.png',
    })
    expect(binFile).toEqual({
      path: 'assets/banner.png',
      binary: true,
      content: null,
    })

    const largeFile = await service.run('read-resource-file', {
      key: 'plugin:media-kit',
      path: 'assets/large-guide.md',
    })
    expect(largeFile).toEqual({
      path: 'assets/large-guide.md',
      binary: false,
      content: bigText,
    })

    // 6. save-resource-file edits one text file without losing binary assets
    await service.run('save-resource-file', {
      key: 'plugin:media-kit',
      path: 'skills/hello/SKILL.md',
      content:
        '---\nname: hello\ndescription: Updated hello\n---\n\nUpdated.\n',
      revision: full.revision!,
    })
    const afterSave = await service.run('read-resource', {
      key: 'plugin:media-kit',
    })
    expect(afterSave.resource.files?.['assets/banner.png']).toBe(
      pngBytes.toString('base64'),
    )
    expect(
      Buffer.from(
        afterSave.resource.files!['skills/hello/SKILL.md'],
        'base64',
      ).toString('utf8'),
    ).toContain('Updated hello')
  })
})
