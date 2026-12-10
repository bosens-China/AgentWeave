import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { handleAdapterCommand } from '../../commands/adapters.js'
import type { CliContext, CliValues } from '../../cli-io.js'
import { createService } from '../../service/index.js'
import { watchRepository } from '../../service/watch.js'
import { applySync, previewSync } from '../index.js'
import {
  installExternalAdapter,
  validateExternalAdapter,
} from '../external/external.js'

const temps: string[] = []
afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

const tsAdapter = (obj: Record<string, unknown>) =>
  `import { defineAdapter } from '@agentweave/core'\nexport default defineAdapter(${JSON.stringify(obj, null, 2)})\n`

it('validates platform adapter configs and rejects built-in platform IDs', () => {
  expect(() =>
    validateExternalAdapter({ id: 'codex', name: 'Codex', root: '~/.codex' }),
  ).toThrow('保留名称')
  expect(() =>
    validateExternalAdapter({ id: 'Bad ID', name: 'Bad', root: '~/.bad' }),
  ).toThrow('平台 ID')
  expect(
    validateExternalAdapter({
      id: 'pi',
      name: 'Pi',
      root: '~/.pi/agent',
      usesSharedSkills: true,
      instructions: '~/.pi/agent/AGENTS.md',
      mcp: { path: '~/.pi/agent/mcp.json' },
    }),
  ).toMatchObject({
    id: 'pi',
    usesSharedSkills: true,
    mcp: {
      path: '~/.pi/agent/mcp.json',
      key: 'mcpServers',
      format: 'jsonc',
      variant: 'standard',
    },
  })
})

it('supports CLI adapter add/list/remove for pure TS plugins, rejects .json files, and notifies watcher', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-ext-adapter-'))
  temps.push(home)
  const root = join(home, 'AgentWeave')
  const service = createService({ home, root })
  await mkdir(join(home, '.pi/agent'), { recursive: true })

  let changes = 0
  const stop = await watchRepository(root, () => {
    changes += 1
  })
  try {
    const jsonFile = join(home, 'pi.json')
    await writeFile(
      jsonFile,
      JSON.stringify({ id: 'pi', name: 'Pi', root: '~/.pi/agent' }),
    )
    await expect(installExternalAdapter(root, jsonFile)).rejects.toThrow(
      'TypeScript',
    )

    const adapterFile = join(home, 'pi.ts')
    await writeFile(
      adapterFile,
      tsAdapter({
        id: 'pi',
        name: 'Pi',
        root: '~/.pi/agent',
        usesSharedSkills: true,
        instructions: '~/.pi/agent/AGENTS.md',
      }),
    )

    const makeCtx = (values: CliValues = { json: true }): CliContext => ({
      values,
      run: service.run,
      print: vi.fn(),
      question: vi.fn(),
      confirm: async () => true,
      chooseCandidates: vi.fn(),
      printPlan: vi.fn(),
    })

    const addCtx = makeCtx()
    await handleAdapterCommand(['add', adapterFile], addCtx)
    expect(addCtx.print).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pi', name: 'Pi' }),
    )

    const listCtx = makeCtx()
    await handleAdapterCommand(['list'], listCtx)
    expect(listCtx.print).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'pi' }),
    ])

    const overview = await service.run('overview', { checkDrift: false })
    expect(overview.targets.some((t) => t.id === 'pi' && t.detected)).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(changes).toBeGreaterThan(0)

    const removeCtx = makeCtx()
    await handleAdapterCommand(['remove', 'pi'], removeCtx)
    expect(removeCtx.print).toHaveBeenCalledWith({ removed: true })
    expect(await service.run('list-adapters')).toEqual([])
  } finally {
    stop()
  }
})

it('reinstalls a TS plugin directory in place and stages replacements safely', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-install-'))
  temps.push(root)
  const source = join(root, 'source')
  const dest = join(root, 'adapters/ext')
  await mkdir(source)
  const manifest = { id: 'ext', name: 'Ext', root: '~/.ext' }
  await writeFile(join(source, 'index.ts'), tsAdapter(manifest))
  await writeFile(join(source, 'asset.txt'), 'first')
  await installExternalAdapter(root, source)
  const alias = join(root, 'alias')
  await symlink(dest, alias, 'dir')
  await installExternalAdapter(root, alias)
  expect(await readFile(join(dest, 'asset.txt'), 'utf8')).toBe('first')

  const nested = join(dest, 'nested')
  await mkdir(nested)
  await writeFile(join(nested, 'index.ts'), tsAdapter(manifest))
  await expect(installExternalAdapter(root, nested)).rejects.toThrow('互相包含')
  await writeFile(join(root, 'index.ts'), tsAdapter(manifest))
  await expect(installExternalAdapter(root, root)).rejects.toThrow('互相包含')

  // Broken TS plugin fails validation before touching existing installation
  await writeFile(join(source, 'index.ts'), 'export default { broken: true }\n')
  await expect(installExternalAdapter(root, source)).rejects.toThrow()
  expect(await readFile(join(dest, 'asset.txt'), 'utf8')).toBe('first')
  expect(await readdir(join(root, 'adapters'))).toEqual(['ext'])

  await writeFile(join(source, 'index.ts'), tsAdapter(manifest))
  await writeFile(join(source, 'asset.txt'), 'replacement')
  await installExternalAdapter(root, source)
  expect(await readFile(join(dest, 'asset.txt'), 'utf8')).toBe('replacement')
  expect(await readdir(dest)).not.toContain('nested')
  expect(await readdir(join(root, 'adapters'))).toEqual(['ext'])
})

it('surfaces TS plugin load diagnostics, supports multi-path instructions with custom blockId, and installs pure TS packages', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-ext-diag-'))
  temps.push(home)
  const root = join(home, 'AgentWeave')
  const service = createService({ home, root })

  // 1) Broken TS plugin is reported in overview.adapterDiagnostics
  await mkdir(join(root, 'adapters'), { recursive: true })
  await writeFile(join(root, 'adapters/broken.ts'), 'export default {{{')
  const withDiag = await service.run('overview', { checkDrift: false })
  expect(withDiag.adapterDiagnostics).toEqual([
    expect.objectContaining({ source: 'broken.ts', id: 'broken' }),
  ])

  // 2) Install a pure TS npm-shaped package (package.json + src/index.ts, zero adapter.json / zero JS)
  const pkgAdapterDir = join(home, 'custom-ts-adapter')
  await mkdir(join(pkgAdapterDir, 'src'), { recursive: true })
  await writeFile(
    join(pkgAdapterDir, 'package.json'),
    JSON.stringify({
      name: 'agentweave-adapter-myagent',
      version: '1.0.0',
      type: 'module',
      exports: { '.': './src/index.ts' },
    }),
  )
  await writeFile(
    join(pkgAdapterDir, 'src/index.ts'),
    `import { defineAdapter } from '@agentweave/core'
export default defineAdapter({
  id: 'myagent',
  name: 'My Agent',
  root: '~/.myagent',
  instructions: ['~/.myagent/OVERRIDE.md', '~/.myagent/AGENTS.md'],
  instructionsBlockId: 'my-team',
  detectPaths: ['~/.myagent'],
  discoverPlugin() { return null },
})
`,
  )
  const installed = await installExternalAdapter(root, pkgAdapterDir)
  expect(installed).toMatchObject({
    id: 'myagent',
    instructions: ['~/.myagent/OVERRIDE.md', '~/.myagent/AGENTS.md'],
    instructionsBlockId: 'my-team',
    entry: './src/index.ts',
    npmPackage: 'agentweave-adapter-myagent',
    npmVersion: '1.0.0',
  })

  // 3) Sync instructions to existing unmanaged file uses custom blockId and has no false localRisk
  await mkdir(join(home, '.myagent'), { recursive: true })
  const overridePath = join(home, '.myagent/OVERRIDE.md')
  await writeFile(overridePath, 'Personal notes\n')
  const plan = await previewSync({
    home,
    repositoryRoot: root,
    targetId: 'myagent',
    kinds: ['instructions'],
    resources: [
      {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text: 'Team rule\n',
      },
    ],
  })
  expect(plan.changes).toHaveLength(1)
  expect(plan.changes[0].localRisk).toBeUndefined()
  await applySync({
    home,
    repositoryRoot: root,
    targetId: 'myagent',
    kinds: ['instructions'],
    resources: [
      {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text: 'Team rule\n',
      },
    ],
    revision: plan.revision,
  })
  expect(await readFile(overridePath, 'utf8')).toBe(
    'Personal notes\n<!-- my-team:start -->\nTeam rule\n<!-- my-team:end -->\n',
  )
})

it('supports compiled JS/MJS community adapter packages and enforces adapterApi and @agentweave/core peerDependencies', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-ext-version-'))
  temps.push(home)
  const root = join(home, 'AgentWeave')

  // 1) Valid compiled .mjs community package with types export, peerDependencies, and agentweave metadata
  const kimiPkgDir = join(home, 'agentweave-adapter-kimi')
  await mkdir(join(kimiPkgDir, 'dist'), { recursive: true })
  await writeFile(
    join(kimiPkgDir, 'package.json'),
    JSON.stringify({
      name: 'agentweave-adapter-kimi',
      version: '1.2.0',
      homepage: 'https://example.test/agentweave-adapter-kimi',
      type: 'module',
      exports: {
        '.': {
          types: './dist/index.d.ts',
          import: './dist/index.mjs',
        },
      },
      peerDependencies: {
        '@agentweave/core': '>=0.1.0 <1.0.0',
      },
      agentweave: {
        adapterApi: 1,
        platformVersion: '>=0.5.0',
      },
    }),
  )
  await writeFile(
    join(kimiPkgDir, 'dist/index.d.ts'),
    'export default {} as any\n',
  )
  await writeFile(
    join(kimiPkgDir, 'dist/index.mjs'),
    `export default {
  apiVersion: 1,
  id: 'kimi',
  name: 'Kimi CLI',
  root: '~/.kimi',
  skills: '~/.kimi/skills',
  detectCommands: ['kimi'],
}\n`,
  )

  const installed = await installExternalAdapter(root, kimiPkgDir)
  expect(installed).toMatchObject({
    apiVersion: 1,
    id: 'kimi',
    name: 'Kimi CLI',
    root: '~/.kimi',
    npmPackage: 'agentweave-adapter-kimi',
    npmVersion: '1.2.0',
    platformVersion: '>=0.5.0',
    homepage: 'https://example.test/agentweave-adapter-kimi',
  })

  // 2) Rejects incompatible agentweave.adapterApi in package.json before executing code
  const futureApiDir = join(home, 'agentweave-adapter-future')
  await mkdir(futureApiDir, { recursive: true })
  await writeFile(
    join(futureApiDir, 'package.json'),
    JSON.stringify({
      name: 'agentweave-adapter-future',
      version: '2.0.0',
      type: 'module',
      main: './index.mjs',
      agentweave: { adapterApi: 2 },
    }),
  )
  await writeFile(
    join(futureApiDir, 'index.mjs'),
    `throw new Error('must not be executed when adapterApi is incompatible')\n`,
  )
  await expect(installExternalAdapter(root, futureApiDir)).rejects.toThrow(
    '适配器协议 v2',
  )

  // 3) Rejects incompatible @agentweave/core peerDependencies range
  const badPeerDir = join(home, 'agentweave-adapter-badpeer')
  await mkdir(badPeerDir, { recursive: true })
  await writeFile(
    join(badPeerDir, 'package.json'),
    JSON.stringify({
      name: 'agentweave-adapter-badpeer',
      version: '3.0.0',
      type: 'module',
      main: './index.mjs',
      peerDependencies: { '@agentweave/core': '^9.0.0' },
      agentweave: { adapterApi: 1 },
    }),
  )
  await writeFile(
    join(badPeerDir, 'index.mjs'),
    `export default { apiVersion: 1, id: 'badpeer', name: 'BadPeer', root: '~/.badpeer' }\n`,
  )
  await expect(installExternalAdapter(root, badPeerDir)).rejects.toThrow(
    '@agentweave/core 版本满足 ^9.0.0',
  )
})
