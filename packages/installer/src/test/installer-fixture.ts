import {
  buildPluginProject,
  defineAdapter,
  loadTsModule,
  type UnifiedAdapter,
} from '@agentweave/core'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach } from 'vitest'

export const exec = promisify(execFile)
const tempDirs: string[] = []

export async function makeTempDir(prefix = 'agentweave-installer-test-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

export async function createAndBuildPluginRepo(root: string) {
  await mkdir(join(root, 'agentweave/skills/review'), { recursive: true })
  await mkdir(join(root, 'agentweave/rules'), { recursive: true })
  await mkdir(join(root, 'agentweave/.pi'), { recursive: true })
  await writeFile(
    join(root, 'agentweave/plugin.json'),
    JSON.stringify({
      name: 'demo-kit',
      version: '1.2.0',
      description: 'Pre-built cross-platform kit',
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
      },
    }),
  )
  await writeFile(
    join(root, 'agentweave/rules/style.md'),
    'Keep functions small.\n',
  )
  await writeFile(join(root, 'agentweave/.pi/pi-note.txt'), 'hello pi\n')

  const piAdapter = (
    await loadTsModule<{ default: UnifiedAdapter }>(
      resolve(import.meta.dirname, '../../../../packages/adapter-pi/index.ts'),
    )
  ).default

  const opencodeAdapter = (
    await loadTsModule<{ default: UnifiedAdapter }>(
      resolve(
        import.meta.dirname,
        '../../../../examples/opencode-adapter/adapter.ts',
      ),
    )
  ).default

  const unsupportedAdapter = defineAdapter({
    id: 'exotic',
    name: 'Exotic',
    compile(_source, ctx) {
      return ctx.compileDefault()
    },
    buildInstallPlan() {
      return {
        method: 'unsupported',
        supported: false,
        unsupportedReason: '需要自定义运行时插件安装',
        steps: [],
      }
    },
  })

  return buildPluginProject({
    from: root,
    extraAdapters: [piAdapter, opencodeAdapter, unsupportedAdapter],
    targets: ['cursor', 'antigravity', 'pi', 'opencode', 'exotic'],
  })
}
