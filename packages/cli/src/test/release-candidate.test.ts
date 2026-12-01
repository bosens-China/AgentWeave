import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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

test('only allows a pending release PR merged at the checked commit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentweave-release-'))
  directories.push(dir)
  const pulls = join(dir, 'pulls.json')
  const pkg = join(dir, 'package.json')
  const manifest = join(dir, 'manifest.json')
  await writeFile(pkg, JSON.stringify({ version: '1.2.3' }))
  await writeFile(manifest, JSON.stringify({ '.': '1.2.3' }))
  const pr = {
    number: 7,
    title: 'chore(main): release 1.2.3',
    merged_at: '2026-01-01T00:00:00Z',
    merge_commit_sha: 'checked-sha',
    base: { ref: 'main' },
    head: { ref: 'release-please--branches--main' },
    labels: [{ name: 'autorelease: pending' }],
  }
  const run = (sha: string) =>
    execFileSync(process.execPath, [script, sha, pulls, pkg, manifest], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  await writeFile(pulls, JSON.stringify([pr]))
  expect(run('checked-sha')).toContain('release=true\nversion=1.2.3\npr=7')
  expect(run('later-sha')).toBe('release=false\n')
  await writeFile(pulls, JSON.stringify([{ ...pr, merged_at: null }]))
  expect(run('checked-sha')).toBe('release=false\n')
  await writeFile(pulls, JSON.stringify([{ ...pr, head: { ref: 'feature' } }]))
  expect(run('checked-sha')).toBe('release=false\n')
  await writeFile(
    pulls,
    JSON.stringify([{ ...pr, labels: [{ name: 'autorelease: tagged' }] }]),
  )
  expect(run('checked-sha')).toBe('release=false\n')
  await writeFile(pulls, JSON.stringify([pr, pr]))
  expect(() => run('checked-sha')).toThrow()
  await writeFile(pulls, JSON.stringify([pr]))
  await writeFile(manifest, JSON.stringify({ '.': '1.2.4' }))
  expect(() => run('checked-sha')).toThrow()
})
