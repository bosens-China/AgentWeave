import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'

const tempDirs: string[] = []

export async function makeTempDir(prefix = 'agentweave-core-manifest-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

export async function createSamplePluginRepo(root: string) {
  await mkdir(join(root, 'agentweave/skills/review'), { recursive: true })
  await mkdir(join(root, 'agentweave/rules'), { recursive: true })
  await mkdir(join(root, 'agentweave/.pi'), { recursive: true })
  await writeFile(
    join(root, 'agentweave/plugin.json'),
    JSON.stringify({
      name: 'demo-kit',
      version: '1.0.0',
      description: 'Demo plugin',
    }),
  )
  await writeFile(
    join(root, 'agentweave/skills/review/SKILL.md'),
    '---\nname: review\ndescription: Review code\n---\n\nCheck diffs.\n',
  )
  await writeFile(
    join(root, 'agentweave/mcp.json'),
    JSON.stringify({
      mcpServers: {
        docs: {
          url: 'https://docs.example.test/mcp',
          headers: { Authorization: 'Bearer ${API_TOKEN}' },
        },
        runner: {
          command: 'npx',
          args: ['-y', '@example/runner'],
          env: { SECRET: '${env:MY_SECRET}' },
        },
      },
    }),
  )
  await writeFile(
    join(root, 'agentweave/rules/style.md'),
    'Keep functions small.\n',
  )
  await writeFile(join(root, 'agentweave/.pi/pi-note.txt'), 'hello pi\n')
}
