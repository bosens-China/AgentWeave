import { installFixtureAgents } from './installed-fixture.js'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { planMcp, readMcp } from '../adapters/mcp/mcp.js'
import { resolveTargets, targetFor } from '../adapters/targets.js'

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-mcp-source-'))
  await installFixtureAgents(home, 'cursor', 'codex', 'claude', 'antigravity')
  return { home }
}

test.each([
  [
    'cursor',
    { command: 'node', args: ['${SAMPLE}'] },
    { command: 'node', args: ['${env:SAMPLE}'] },
  ],
] as const)(
  'repairs old %s wire format once and preserves sibling entries',
  async (id, previous, expected) => {
    const { home } = await fixture()
    try {
      const target = targetFor(await resolveTargets({ home }), id)
      const path = target.mcp!.path
      await mkdir(target.root, { recursive: true })
      const keep = { command: 'other', custom: true }
      const reserved = { command: '${workspaceFolder}/bin' }
      await writeFile(
        path,
        JSON.stringify({ mcpServers: { old: previous, keep, reserved } }),
      )
      const snapshot = await readMcp(target)
      if (id === 'cursor')
        expect(snapshot.invalidEntries[0]?.reason).toContain('command')
      const resource = snapshot.entries.get('old')!.resource
      const desired = new Map([[resource.id, resource]])
      const plan = planMcp(target, snapshot, desired, () => false, [])
      expect(plan.changes.map((change) => change.action)).toEqual(['overwrite'])
      const text = plan.operations[0].text!
      expect(JSON.parse(text)).toEqual({
        mcpServers: { old: expected, keep, reserved },
      })
      await writeFile(path, text)
      expect(
        planMcp(target, await readMcp(target), desired, () => false, [])
          .changes,
      ).toEqual([])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)

test('reports all configuration conversion failures for one MCP and keeps its local entry', async () => {
  const { home } = await fixture()
  try {
    const baseTarget = targetFor(await resolveTargets({ home }), 'antigravity')
    const target = {
      ...baseTarget,
      mcp: { ...baseTarget.mcp!, variant: 'plain' },
    }
    const path = target.mcp.path
    await mkdir(target.root, { recursive: true })
    const raw = JSON.stringify({
      mcpServers: { sample: { command: 'keep-me' } },
    })
    await writeFile(path, raw)
    const resource = {
      kind: 'mcp' as const,
      id: 'sample',
      name: 'sample',
      config: {
        type: 'sse',
        url: 'https://${HOST}/${ROUTE}',
        envHeaders: { 'X-Sample': 'HEADER' },
        headers: { 'X-Static': 'secret-literal-${ONE}-${TWO}-${ONE}' },
        bearerTokenEnvVar: 'TOKEN',
      },
    }
    const plan = planMcp(
      target,
      await readMcp(target),
      new Map([['sample', resource]]),
      () => true,
      [],
    )
    const message = Object.values(plan.skipped!)[0]
    for (const reason of [
      'MCP 配置转换失败',
      'SSE',
      'url 无法转换环境变量引用 HOST',
      'url 无法转换环境变量引用 ROUTE',
      'envHeaders.X-Sample',
      'headers.X-Static 无法转换环境变量引用 ONE',
      'headers.X-Static 无法转换环境变量引用 TWO',
      'bearerTokenEnvVar',
    ])
      expect(message).toContain(reason)
    expect(message.match(/引用 ONE/g)).toHaveLength(1)
    expect(message).not.toContain('secret-literal')
    expect(plan.operations).toEqual([])
    expect(await readFile(path, 'utf8')).toBe(raw)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
