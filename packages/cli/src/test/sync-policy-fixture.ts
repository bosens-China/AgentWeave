import type { Resource, SyncRequest } from '@agentweave/protocol'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type { CliContext, CliRun, CliValues } from '../cli-io.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

export let home: string, service: ReturnType<typeof createService>
export function restartService() {
  service = createService({ home, root: join(home, 'central') })
}

export const skillText = (body: string) =>
  `---\nname: guide\ndescription: Fixture skill\n---\n${body}\n`

export async function file(relative: string, content: string) {
  const path = join(home, relative)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}

export async function apply(request: SyncRequest) {
  const plan = await service.run('preview-sync', request)
  await service.run('apply-sync', { ...request, revision: plan.revision })
  return plan
}

export async function importLocal(targetId: string, kinds: string[]) {
  const scan = await service.run('scan', { targetIds: [targetId] })
  return service.run('import', {
    targetIds: [targetId],
    selections: scan.candidates
      .filter((c) => kinds.includes(c.resource.kind))
      .map((c) => ({ id: c.id })),
  })
}

export async function plugin() {
  await file(
    '.cursor/plugins/local/pack/.cursor-plugin/plugin.json',
    '{"name":"pack"}',
  )
  await file(
    '.cursor/plugins/local/pack/skills/guide/SKILL.md',
    skillText('plugin'),
  )
  await file(
    '.cursor/plugins/local/pack/.mcp.json',
    '{"mcpServers":{"echo":{"command":"same"}}}',
  )
  await file('.cursor/plugins/local/pack/AGENTS.md', 'global')
  await importLocal('cursor', ['plugin'])
}

export async function saveSkill(body: string) {
  const resource: Resource = {
    kind: 'skill',
    id: 'guide',
    name: 'guide',
    files: { 'SKILL.md': Buffer.from(skillText(body)).toString('base64') },
  }
  const revision = (await service.run('overview', { checkDrift: false }))
    .resourceRevisions['skill:guide']
  return service.run('save-resource', {
    resource,
    replace: !!revision,
    revision,
  })
}

export function cliContext(values: CliValues, run: CliRun = service.run) {
  return {
    values,
    run,
    print: vi.fn(),
    confirm: async () => true,
    question: vi.fn(),
    chooseCandidates: vi.fn(),
    printPlan: vi.fn(),
  } satisfies CliContext
}

export const skillScope: SyncRequest = { targetId: 'cursor', kinds: ['skill'] }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-sync-risk-'))
  await installFixtureAgents(home, 'cursor', 'codex', 'opencode')
  service = createService({ home, root: join(home, 'central') })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})
