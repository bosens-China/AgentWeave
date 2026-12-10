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
    ['packages/adapter-pi', '@agentweave/adapter-pi', '1.0.1'],
    ['packages/cli', '@agentweave/cli', '0.4.1'],
  ] as const) {
    await mkdir(join(dir, pkgPath), { recursive: true })
    await writeFile(
      join(dir, pkgPath, 'package.json'),
      JSON.stringify({ name, version }),
    )
  }
  const config = join(dir, 'release-please-config.json')
  const manifest = join(dir, '.release-please-manifest.json')
  const pulls = join(dir, 'pulls.json')
  await copyFile(resolve('release-please-config.json'), config)
  await writeFile(
    manifest,
    JSON.stringify({
      'packages/core': '0.1.1',
      'packages/installer': '0.1.0',
      'packages/adapter-pi': '1.0.1',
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

  const piPr = {
    ...corePr,
    number: 14,
    title: 'chore(main): release adapter-pi 1.0.1',
    head: { ref: 'release-please--branches--main--components--adapter-pi' },
    merge_commit_sha: 'pi-sha',
  }

  await writeFile(pulls, JSON.stringify([cliPr, corePr, piPr]))
  expect(run('cli-sha')).toContain(
    'release=true\npr=12\npackages=[{"path":"packages/cli","name":"@agentweave/cli","component":"cli","version":"0.4.1","tag":"cli-v0.4.1"}]',
  )
  expect(run('core-sha')).toContain(
    'release=true\npr=13\npackages=[{"path":"packages/core","name":"@agentweave/core","component":"core","version":"0.1.1","tag":"core-v0.1.1"}]',
  )
  expect(run('pi-sha')).toContain(
    'release=true\npr=14\npackages=[{"path":"packages/adapter-pi","name":"@agentweave/adapter-pi","component":"adapter-pi","version":"1.0.1","tag":"adapter-pi-v1.0.1"}]',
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
      'packages/adapter-pi': '1.0.1',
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
      'packages/adapter-pi': '1.0.0',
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
    },
    {
      path: 'packages/adapter-pi',
      name: '@agentweave/adapter-pi',
      component: 'adapter-pi',
      version: '1.0.1',
      tag: 'adapter-pi-v1.0.1',
    },
    {
      path: 'packages/cli',
      name: '@agentweave/cli',
      component: 'cli',
      version: '0.4.1',
      tag: 'cli-v0.4.1',
    },
  ])

  // Unchanged manifest throws instead of silently publishing nothing
  await writeFile(
    prevManifest,
    JSON.stringify({
      'packages/core': '0.1.1',
      'packages/installer': '0.1.0',
      'packages/adapter-pi': '1.0.1',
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
  await writeFile(tagsFile, 'install-v0.1.0\ncli-v0.4.0\n')

  const output = run('fix-sha', undefined, ['--dispatch', '--tags', tagsFile])
  expect(output).toContain('release=true\npr=8\n')
  const packagesLine = output
    .split('\n')
    .find((line) => line.startsWith('packages='))!
  const published = JSON.parse(packagesLine.slice('packages='.length))
  expect(published.map((pkg: { tag: string }) => pkg.tag)).toEqual([
    'core-v0.1.1',
    'adapter-pi-v1.0.1',
    'cli-v0.4.1',
  ])

  await writeFile(
    tagsFile,
    'core-v0.1.1\ninstall-v0.1.0\nadapter-pi-v1.0.1\ncli-v0.4.1\n',
  )
  expect(run('fix-sha', undefined, ['--dispatch', '--tags', tagsFile])).toBe(
    'release=false\n',
  )
})
