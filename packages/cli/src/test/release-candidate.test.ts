import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test } from 'vitest'

const directories: string[] = []
const script = resolve('.github/scripts/release-candidate.mjs')

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

async function createFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'agentweave-release-'))
  directories.push(dir)
  for (const [pkgPath, name, version] of [
    ['packages/core', '@agentweave/core', '0.1.1'],
    ['packages/installer', '@agentweave/install', '0.1.0'],
    ['packages/cli', '@agentweave/cli', '0.4.1'],
  ] as const) {
    await mkdir(join(dir, pkgPath), { recursive: true })
    await writeFile(
      join(dir, pkgPath, 'package.json'),
      JSON.stringify({ name, version }),
    )
  }
  await mkdir(join(dir, 'agentweave'), { recursive: true })
  await writeFile(
    join(dir, 'agentweave/plugin.json'),
    JSON.stringify({ name: 'agentweave', version: '0.2.0' }),
  )
  await writeFile(join(dir, 'agentweave/version.txt'), '0.2.0\n')
  const config = join(dir, 'release-please-config.json')
  const manifest = join(dir, '.release-please-manifest.json')
  const pulls = join(dir, 'pulls.json')
  await copyFile(resolve('release-please-config.json'), config)
  await writeFile(
    manifest,
    JSON.stringify({
      'packages/core': '0.1.1',
      'packages/installer': '0.1.0',
      agentweave: '0.2.0',
      '.': '0.4.1',
    }),
  )
  const prevManifest = join(dir, 'prev-manifest.json')
  const tagsFile = join(dir, 'tags.txt')
  const run = (sha: string, prevFile?: string, extraArgs: string[] = []) =>
    execFileSync(
      process.execPath,
      [
        script,
        sha,
        pulls,
        config,
        manifest,
        dir,
        ...(prevFile ? [prevFile] : []),
        ...extraArgs,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  return { dir, pulls, manifest, prevManifest, tagsFile, run }
}

test('identifies package releases with separate versions and the root CLI component', async () => {
  const { pulls, manifest, run } = await createFixture()
  const cliPr = {
    number: 12,
    title: 'chore(main): release cli 0.4.1',
    merged_at: '2026-01-01T00:00:00Z',
    merge_commit_sha: 'cli-sha',
    base: { ref: 'main' },
    head: { ref: 'release-please--branches--main--components--cli' },
    labels: [{ name: 'autorelease: pending' }],
  }
  const corePr = {
    number: 13,
    title: 'chore(main): release core 0.1.1',
    merged_at: '2026-01-02T00:00:00Z',
    merge_commit_sha: 'core-sha',
    base: { ref: 'main' },
    head: { ref: 'release-please--branches--main--components--core' },
    labels: [{ name: 'autorelease: pending' }],
  }

  const installPr = {
    ...corePr,
    number: 14,
    title: 'chore(main): release install 0.1.0',
    head: { ref: 'release-please--branches--main--components--install' },
    merge_commit_sha: 'install-sha',
  }
  const pluginPr = {
    ...corePr,
    number: 15,
    title: 'chore(main): release plugin 0.2.0',
    head: { ref: 'release-please--branches--main--components--plugin' },
    merge_commit_sha: 'plugin-sha',
  }

  await writeFile(pulls, JSON.stringify([cliPr, corePr, installPr, pluginPr]))
  expect(run('cli-sha')).toContain(
    'release=true\npr=12\npackages=[{"path":"packages/cli","name":"@agentweave/cli","component":"cli","version":"0.4.1","tag":"cli-v0.4.1","publishNpm":true}]',
  )
  expect(run('core-sha')).toContain(
    'release=true\npr=13\npackages=[{"path":"packages/core","name":"@agentweave/core","component":"core","version":"0.1.1","tag":"core-v0.1.1","publishNpm":true}]',
  )
  expect(run('install-sha')).toContain(
    'release=true\npr=14\npackages=[{"path":"packages/installer","name":"@agentweave/install","component":"install","version":"0.1.0","tag":"install-v0.1.0","publishNpm":true}]',
  )
  expect(run('plugin-sha')).toContain(
    'release=true\npr=15\npackages=[{"path":"agentweave","name":"agentweave","component":"plugin","version":"0.2.0","tag":"plugin-v0.2.0","publishNpm":false}]',
  )
  expect(run('other-sha')).toBe('release=false\n')

  await writeFile(pulls, JSON.stringify([{ ...cliPr, merged_at: null }]))
  expect(run('cli-sha')).toBe('release=false\n')

  await writeFile(pulls, JSON.stringify([{ ...cliPr, head: { ref: 'feat' } }]))
  expect(run('cli-sha')).toBe('release=false\n')

  await writeFile(
    pulls,
    JSON.stringify([{ ...cliPr, labels: [{ name: 'autorelease: tagged' }] }]),
  )
  expect(run('cli-sha')).toBe('release=false\n')

  await writeFile(pulls, JSON.stringify([cliPr, cliPr]))
  expect(() => run('cli-sha')).toThrow()

  await writeFile(pulls, JSON.stringify([cliPr]))
  await writeFile(
    manifest,
    JSON.stringify({
      'packages/core': '0.1.1',
      'packages/installer': '0.1.0',
      '.': '0.4.2',
    }),
  )
  expect(() => run('cli-sha')).toThrow()
})

test('identifies all bumped packages from a single combined release-please PR', async () => {
  const { pulls, prevManifest, run } = await createFixture()
  const combinedPr = {
    number: 20,
    title: 'chore(main): release',
    merged_at: '2026-01-03T00:00:00Z',
    merge_commit_sha: 'combined-sha',
    base: { ref: 'main' },
    head: { ref: 'release-please--branches--main' },
    labels: [{ name: 'autorelease: pending' }],
  }
  await writeFile(pulls, JSON.stringify([combinedPr]))
  await writeFile(
    prevManifest,
    JSON.stringify({
      'packages/core': '0.1.0',
      'packages/installer': '0.1.0',
      agentweave: '0.1.0',
      '.': '0.4.0',
    }),
  )

  const output = run('combined-sha', prevManifest)
  expect(output).toContain('release=true\npr=20\n')
  const packagesLine = output
    .split('\n')
    .find((line) => line.startsWith('packages='))!
  const published = JSON.parse(packagesLine.slice('packages='.length))
  expect(published).toEqual([
    {
      path: 'packages/core',
      name: '@agentweave/core',
      component: 'core',
      version: '0.1.1',
      tag: 'core-v0.1.1',
      publishNpm: true,
    },
    {
      path: 'agentweave',
      name: 'agentweave',
      component: 'plugin',
      version: '0.2.0',
      tag: 'plugin-v0.2.0',
      publishNpm: false,
    },
    {
      path: 'packages/cli',
      name: '@agentweave/cli',
      component: 'cli',
      version: '0.4.1',
      tag: 'cli-v0.4.1',
      publishNpm: true,
    },
  ])

  // Unchanged manifest throws instead of silently publishing nothing
  await writeFile(
    prevManifest,
    JSON.stringify({
      'packages/core': '0.1.1',
      'packages/installer': '0.1.0',
      agentweave: '0.2.0',
      '.': '0.4.1',
    }),
  )
  expect(() => run('combined-sha', prevManifest)).toThrow()
})

test('supports --dispatch backfill for untagged manifest versions and attaches pending PR', async () => {
  const { pulls, tagsFile, run } = await createFixture()
  const pendingPr = {
    number: 8,
    title: 'chore: release main',
    merged_at: '2026-01-03T00:00:00Z',
    merge_commit_sha: 'earlier-sha',
    base: { ref: 'main' },
    head: { ref: 'release-please--branches--main' },
    labels: [{ name: 'autorelease: pending' }],
  }
  await writeFile(pulls, JSON.stringify([pendingPr]))
  await writeFile(tagsFile, 'install-v0.1.0\nplugin-v0.2.0\ncli-v0.4.0\n')

  const output = run('fix-sha', undefined, ['--dispatch', '--tags', tagsFile])
  expect(output).toContain('release=true\npr=8\n')
  const packagesLine = output
    .split('\n')
    .find((line) => line.startsWith('packages='))!
  const published = JSON.parse(packagesLine.slice('packages='.length))
  expect(published.map((pkg: { tag: string }) => pkg.tag)).toEqual([
    'core-v0.1.1',
    'cli-v0.4.1',
  ])

  await writeFile(
    tagsFile,
    'core-v0.1.1\ninstall-v0.1.0\nplugin-v0.2.0\ncli-v0.4.1\n',
  )
  expect(run('fix-sha', undefined, ['--dispatch', '--tags', tagsFile])).toBe(
    'release=false\n',
  )
})

test('rejects release when plugin.json or version.txt drifts from manifest', async () => {
  const { dir, pulls, run } = await createFixture()
  await writeFile(
    join(dir, 'agentweave/plugin.json'),
    JSON.stringify({ name: 'agentweave', version: '0.1.9' }),
  )
  await writeFile(
    pulls,
    JSON.stringify([
      {
        number: 30,
        title: 'chore(main): release plugin 0.2.0',
        merged_at: '2026-01-04T00:00:00Z',
        merge_commit_sha: 'drift-sha',
        base: { ref: 'main' },
        head: { ref: 'release-please--branches--main--components--plugin' },
        labels: [{ name: 'autorelease: pending' }],
      },
    ]),
  )
  expect(() => run('drift-sha')).toThrow(/plugin\.json/)

  await writeFile(
    join(dir, 'agentweave/plugin.json'),
    JSON.stringify({ name: 'agentweave', version: '0.2.0' }),
  )
  await writeFile(join(dir, 'agentweave/version.txt'), '0.1.9\n')
  expect(() => run('drift-sha')).toThrow(/version\.txt/)
})
