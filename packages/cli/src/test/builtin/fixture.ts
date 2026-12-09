import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { createService } from '../../service/index.js'
import { installFixtureAgents } from '../installed-fixture.js'

export let home: string,
  codex: string,
  bundle: string,
  service: ReturnType<typeof createService>
export const skill =
  '---\nname: review\ndescription: Review a change\n---\nReview it.\n'
export const manifest = '.codex-plugin/plugin.json'
export const browserManifest = JSON.stringify({
  name: 'browser',
  version: '1',
  skills: './skills/',
})
export async function file(path: string, contents: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
}
export async function registry(source = bundle) {
  const entries = ['browser@openai-bundled', 'notes@openai-curated-remote']
  await file(
    join(codex, 'config.toml'),
    `[marketplaces.openai-bundled]\nsource_type="local"\nsource=${JSON.stringify(source)}\n` +
      entries.map((id) => `[plugins."${id}"]\nenabled=true\n`).join(''),
  )
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agentweave-builtin-'))
  await installFixtureAgents(home, 'codex', 'claude', 'cursor')
  if (process.platform === 'win32')
    for (const id of ['codex', 'claude'])
      await file(join(home, '.local/bin', id + '.exe'), '')
  codex = join(home, '.codex')
  bundle = join(codex, '.tmp/bundled-marketplaces/openai-bundled')
  await file(
    join(bundle, '.agents/plugins/marketplace.json'),
    JSON.stringify({
      name: 'openai-bundled',
      plugins: [
        {
          name: 'browser',
          source: { source: 'local', path: './plugins/browser' },
        },
      ],
    }),
  )
  await file(join(bundle, 'plugins/browser', manifest), browserManifest)
  await file(join(bundle, 'plugins/browser/skills/review/SKILL.md'), skill)
  await file(
    join(codex, 'plugins/cache/openai-bundled/browser/1', manifest),
    browserManifest,
  )
  await file(
    join(codex, 'plugins/cache/openai-curated-remote/notes/1', manifest),
    '{"name":"notes"}',
  )
  await registry()
  service = createService({ home, root: join(home, 'central') })
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

export const computerUseCommand =
  './Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient'

export async function installBuiltinComputerUse() {
  await file(
    join(bundle, '.agents/plugins/marketplace.json'),
    JSON.stringify({
      name: 'openai-bundled',
      plugins: [
        {
          name: 'computer-use',
          source: { source: 'local', path: './plugins/computer-use' },
        },
      ],
    }),
  )
  await file(
    join(bundle, 'plugins/computer-use', manifest),
    '{"name":"computer-use"}',
  )
  await file(
    join(codex, 'plugins/cache/openai-bundled/computer-use/1', manifest),
    '{"name":"computer-use"}',
  )
  await file(
    join(codex, 'config.toml'),
    `[marketplaces.openai-bundled]\nsource_type="local"\nsource=${JSON.stringify(bundle)}\n` +
      `[plugins."computer-use@openai-bundled"]\nenabled=true\n` +
      `[mcp_servers.computer-use]\ncommand=${JSON.stringify(computerUseCommand)}\nargs=["mcp"]\ncwd="."\nenabled=false\n`,
  )
}
