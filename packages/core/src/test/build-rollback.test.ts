import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { buildPluginProject } from '../build/build.js'

const failure = vi.hoisted(() => ({ destination: '', restore: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (to === failure.destination && from.includes('.agentweave-stage-')) {
        if (!from.includes('__backup') || failure.restore)
          throw new Error('simulated rename failure')
      }
      return fs.rename(from, to)
    },
  }
})

const dirs: string[] = []
afterEach(async () => {
  failure.destination = ''
  failure.restore = false
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

it.each([
  'codex/demo',
  '.agents/plugins/marketplace.json',
  'agentweave-build.json',
])('restores %s when replacing it fails', async (path) => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-rollback-'))
  dirs.push(root)
  await mkdir(join(root, 'agentweave/skills/demo'), { recursive: true })
  await writeFile(
    join(root, 'agentweave/plugin.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0' }),
  )
  await writeFile(
    join(root, 'agentweave/skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: demo\n---\ncontent\n',
  )
  await buildPluginProject({ from: root, targets: ['codex'] })
  const file = path === 'codex/demo' ? `${path}/plugin.json` : path
  const before = await readFile(join(root, file), 'utf8')
  failure.destination = join(root, path)
  await expect(
    buildPluginProject({
      from: root,
      targets: ['codex'],
      pluginVersion: '2.0.0',
    }),
  ).rejects.toThrow('simulated rename failure')
  expect(await readFile(join(root, file), 'utf8')).toBe(before)
})

it('keeps the backup when restoring it also fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentweave-rollback-'))
  dirs.push(root)
  await mkdir(join(root, 'agentweave/skills/demo'), { recursive: true })
  await writeFile(
    join(root, 'agentweave/plugin.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0' }),
  )
  await writeFile(
    join(root, 'agentweave/skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: demo\n---\ncontent\n',
  )
  await buildPluginProject({ from: root, targets: ['codex'] })
  failure.destination = join(root, 'codex/demo')
  failure.restore = true
  await expect(
    buildPluginProject({ from: root, targets: ['codex'] }),
  ).rejects.toThrow('备份保留在')
  const stage = (await readdir(root)).find((name) =>
    name.startsWith('.agentweave-stage-'),
  )
  expect(stage).toBeDefined()
  expect(
    await readFile(
      join(root, stage!, '__backup/targets/codex/demo/plugin.json'),
      'utf8',
    ),
  ).toContain('1.0.0')
})
