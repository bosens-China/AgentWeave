import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { createService } from '../../service/index.js'
import { installFixtureAgents } from '../installed-fixture.js'

const fixtureDirectories: string[] = []

export async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-workflow-'))
  fixtureDirectories.push(home)
  await installFixtureAgents(home, 'cursor', 'codex', 'claude', 'antigravity')
  return {
    home,
    service: createService({ home, root: join(home, 'AgentWeave') }),
  }
}

export async function writeSkill(
  home: string,
  directory: string,
  id: string,
  body: string,
) {
  const path = join(home, directory, id)
  await mkdir(path, { recursive: true })
  const file = join(path, 'SKILL.md')
  await writeFile(
    file,
    `---\nname: ${id}\ndescription: Fixture skill\n---\n${body}\n`,
  )
  return file
}

afterEach(async () => {
  await Promise.all(
    fixtureDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  )
})
