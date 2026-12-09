import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { pluginFromFiles } from '../../central/plugin/plugin.js'
import { installFixtureAgents } from '../../test/installed-fixture.js'
import { applySync, previewSync } from '../index.js'
import type { SyncOptions } from '../types.js'

export let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agentweave-adapter-'))
  await installFixtureAgents(home, 'cursor')
})

afterEach(async () => {
  await rm(home, { force: true, recursive: true })
})

export const bytes = (value: string) => Buffer.from(value).toString('base64')

export const docsPlugin = () => {
  const resource = pluginFromFiles({
    'plugin.json': bytes(
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'docs-helper',
        version: '1.0.0',
        description: 'Read documentation',
      }),
    ),
    'skills/review/SKILL.md': bytes(
      '---\nname: review\ndescription: Review documentation\n---\nReview the changes.',
    ),
    'mcp.json': bytes(
      JSON.stringify({
        mcpServers: {
          docs: { type: 'streamable-http', url: 'https://example.com/mcp' },
        },
      }),
    ),
    'hooks/hooks.json': bytes('{"hooks":{}}'),
  })
  if (!resource?.components) throw new Error('Missing fixture components')
  return { ...resource, components: resource.components }
}

export async function sync(options: SyncOptions) {
  const plan = await previewSync(options)
  return applySync({ ...options, revision: plan.revision })
}
