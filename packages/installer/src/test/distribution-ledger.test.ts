import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanupStaleDistributionLedger } from '../distribution-ledger.js'
import { installFromBuildManifest, loadBuildArtifacts } from '../index.js'
import { uninstallPlugin } from '../uninstall.js'
import { createAndBuildPluginRepo, makeTempDir } from './installer-fixture.js'

describe('standalone installer distribution ledger cleanup', () => {
  it('cleans stale plugin ledger entries on Pi, Cursor, and Antigravity install while preserving other entries', async () => {
    const repoRoot = await makeTempDir('aw-inst-ledger-repo-')
    const home = await makeTempDir('aw-inst-ledger-home-')
    await createAndBuildPluginRepo(repoRoot)
    const loaded = await loadBuildArtifacts(repoRoot)

    const distDir = join(home, '.agentweave/distribution')
    await mkdir(distDir, { recursive: true })

    // Seed stale Pi ghost-path ledger + pending journal + unrelated entry
    const piLedgerPath = join(distDir, 'pi.json')
    const piPendingPath = `${piLedgerPath}.pending`
    await writeFile(
      piLedgerPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: join(
            home,
            '.pi/agent/agentweave-packages/demo-kit-ea145bbd016606e0',
          ),
          hash: 'stale-pi-hash',
          origin: 'created',
        },
        'plugin:other-kit': {
          owners: ['other-kit'],
          path: join(
            home,
            '.pi/agent/agentweave-packages/other-kit-1111222233334444',
          ),
          hash: 'keep-me',
          origin: 'created',
        },
      }),
    )
    await writeFile(
      piPendingPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: join(
            home,
            '.pi/agent/agentweave-packages/demo-kit-ea145bbd016606e0',
          ),
          hash: 'stale-pi-hash',
          origin: 'created',
        },
      }),
    )

    // Seed stale Cursor ledger (same path, old hash + old backup)
    const cursorLedgerPath = join(distDir, 'cursor.json')
    await writeFile(
      cursorLedgerPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: join(home, '.cursor/plugins/local/demo-kit'),
          hash: 'old-cursor-hash',
          origin: 'replaced',
          backup: {
            kind: 'plugin',
            id: 'demo-kit',
            name: 'demo-kit',
            files: {},
          },
        },
        'skill:standalone': {
          owners: ['other'],
          path: join(home, '.agents/skills/standalone'),
          hash: 'skill-hash',
          origin: 'created',
        },
      }),
    )

    // Seed stale Antigravity ledger
    const agLedgerPath = join(distDir, 'antigravity.json')
    await writeFile(
      agLedgerPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: join(home, '.gemini/config/plugins/demo-kit'),
          hash: 'old-ag-hash',
          origin: 'created',
        },
      }),
    )

    // Dry-run must NOT modify any distribution ledger file
    await installFromBuildManifest({
      buildDir: loaded.buildDir,
      manifest: loaded.manifest,
      targets: ['pi', 'cursor', 'antigravity'],
      home,
      dryRun: true,
    })
    expect(
      Object.keys(JSON.parse(await readFile(piLedgerPath, 'utf8'))),
    ).toContain('plugin:demo-kit')
    expect(
      Object.keys(JSON.parse(await readFile(cursorLedgerPath, 'utf8'))),
    ).toContain('plugin:demo-kit')

    // Actual install cleans stale demo-kit entries across all targets and removes empty .pending
    const result = await installFromBuildManifest({
      buildDir: loaded.buildDir,
      manifest: loaded.manifest,
      targets: ['pi', 'cursor', 'antigravity'],
      home,
    })
    expect(result.results).toHaveLength(3)

    const piAfter = JSON.parse(await readFile(piLedgerPath, 'utf8')) as Record<
      string,
      unknown
    >
    expect(piAfter['plugin:demo-kit']).toBeUndefined()
    expect(piAfter['plugin:other-kit']).toBeDefined()
    await expect(stat(piPendingPath)).rejects.toMatchObject({ code: 'ENOENT' })

    const cursorAfter = JSON.parse(
      await readFile(cursorLedgerPath, 'utf8'),
    ) as Record<string, unknown>
    expect(cursorAfter['plugin:demo-kit']).toBeUndefined()
    expect(cursorAfter['skill:standalone']).toBeDefined()

    const agAfter = JSON.parse(await readFile(agLedgerPath, 'utf8')) as Record<
      string,
      unknown
    >
    expect(agAfter['plugin:demo-kit']).toBeUndefined()
  })

  it('silently skips missing or malformed distribution ledger files without affecting installation', async () => {
    const repoRoot = await makeTempDir('aw-inst-ledger-bad-repo-')
    const home = await makeTempDir('aw-inst-ledger-bad-home-')
    await createAndBuildPluginRepo(repoRoot)
    const loaded = await loadBuildArtifacts(repoRoot)

    const distDir = join(home, '.agentweave/distribution')
    await mkdir(distDir, { recursive: true })
    // Corrupted JSON in cursor.json, missing pi.json
    const brokenCursorLedger = '{not-valid-json'
    await writeFile(join(distDir, 'cursor.json'), brokenCursorLedger)

    const result = await installFromBuildManifest({
      buildDir: loaded.buildDir,
      manifest: loaded.manifest,
      targets: ['pi', 'cursor'],
      home,
    })
    expect(result.results).toHaveLength(2)
    expect(await readFile(join(distDir, 'cursor.json'), 'utf8')).toBe(
      brokenCursorLedger,
    )
  })

  it('cleans stale ledger entry on standalone uninstall and rejects unsafe target ids', async () => {
    const repoRoot = await makeTempDir('aw-inst-ledger-uninst-repo-')
    const home = await makeTempDir('aw-inst-ledger-uninst-home-')
    await createAndBuildPluginRepo(repoRoot)
    const loaded = await loadBuildArtifacts(repoRoot)

    await installFromBuildManifest({
      buildDir: loaded.buildDir,
      manifest: loaded.manifest,
      targets: ['pi'],
      home,
    })

    const distDir = join(home, '.agentweave/distribution')
    await mkdir(distDir, { recursive: true })
    const piLedgerPath = join(distDir, 'pi.json')
    await writeFile(
      piLedgerPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: join(home, '.pi/agent/agentweave-packages/demo-kit'),
          hash: 're-synced-hash',
          origin: 'reused',
        },
      }),
    )

    // Unsafe targetId is ignored silently
    await cleanupStaleDistributionLedger({
      home,
      targetId: '../escape',
      pluginName: 'demo-kit',
      installedPaths: ['/tmp/demo'],
    })

    const uninstallResult = await uninstallPlugin({
      pluginName: 'demo-kit',
      targets: ['pi'],
      home,
    })
    expect(uninstallResult.results[0]?.found).toBe(true)
    expect(JSON.parse(await readFile(piLedgerPath, 'utf8'))).toEqual({})
  })

  it('refuses to follow symlinked .agentweave or distribution parent directories', async () => {
    if (process.platform === 'win32') return

    // Case 1: ~/.agentweave itself is a symlink to outside directory
    const home1 = await makeTempDir('aw-inst-sym-home1-')
    const outside1 = await makeTempDir('aw-inst-sym-out1-')
    await mkdir(join(outside1, 'distribution'), { recursive: true })
    const outsideLedger1 = join(outside1, 'distribution/cursor.json')
    const initialPayload = JSON.stringify({
      'plugin:demo-kit': {
        owners: ['demo-kit'],
        path: join(home1, '.cursor/plugins/local/demo-kit'),
        hash: 'old-hash',
        origin: 'created',
      },
    })
    await writeFile(outsideLedger1, initialPayload)
    await symlink(outside1, join(home1, '.agentweave'))

    await cleanupStaleDistributionLedger({
      home: home1,
      targetId: 'cursor',
      pluginName: 'demo-kit',
      installedPaths: [join(home1, '.cursor/plugins/local/demo-kit')],
    })
    expect(await readFile(outsideLedger1, 'utf8')).toBe(initialPayload)

    // Case 2: ~/.agentweave/distribution is a symlink to outside directory
    const home2 = await makeTempDir('aw-inst-sym-home2-')
    const outside2 = await makeTempDir('aw-inst-sym-out2-')
    const outsideLedger2 = join(outside2, 'cursor.json')
    await writeFile(outsideLedger2, initialPayload)
    await mkdir(join(home2, '.agentweave'), { recursive: true })
    await symlink(outside2, join(home2, '.agentweave/distribution'))

    await cleanupStaleDistributionLedger({
      home: home2,
      targetId: 'cursor',
      pluginName: 'demo-kit',
      installedPaths: [join(home2, '.cursor/plugins/local/demo-kit')],
    })
    expect(await readFile(outsideLedger2, 'utf8')).toBe(initialPayload)
  })

  it('prunes corrupted empty/missing-hash records on install takeover and preserves live CLI-managed Pi package ledger on partial AGENTS.md uninstall', async () => {
    const home = await makeTempDir('aw-inst-ledger-edge-')
    const distDir = join(home, '.agentweave/distribution')
    await mkdir(distDir, { recursive: true })

    // Part 1: Install takeover (forceRemove = false) cleans records with empty or missing hash
    const cursorLedgerPath = join(distDir, 'cursor.json')
    const cursorPath = join(home, '.cursor/plugins/local/demo-kit')
    await writeFile(
      cursorLedgerPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: cursorPath,
          hash: '',
          origin: 'created',
        },
        'plugin:other': {
          owners: ['other'],
          path: join(home, '.cursor/plugins/local/other'),
          hash: 'keep',
          origin: 'created',
        },
      }),
    )
    await cleanupStaleDistributionLedger({
      home,
      targetId: 'cursor',
      pluginName: 'demo-kit',
      installedPaths: [cursorPath],
    })
    const cursorAfterEmpty = JSON.parse(
      await readFile(cursorLedgerPath, 'utf8'),
    ) as Record<string, unknown>
    expect(cursorAfterEmpty['plugin:demo-kit']).toBeUndefined()
    expect(cursorAfterEmpty['plugin:other']).toBeDefined()

    // Missing hash field is also cleaned on install takeover
    await writeFile(
      cursorLedgerPath,
      JSON.stringify({
        'plugin:demo-kit': {
          owners: ['demo-kit'],
          path: cursorPath,
          origin: 'created',
        },
      }),
    )
    await cleanupStaleDistributionLedger({
      home,
      targetId: 'cursor',
      pluginName: 'demo-kit',
      installedPaths: [cursorPath],
    })
    expect(JSON.parse(await readFile(cursorLedgerPath, 'utf8'))).toEqual({})

    // Part 2: Pi hybrid uninstall that only removes AGENTS.md rule block must NOT delete
    // the still-live management-CLI package ledger entry (<name>-<16hex>)
    const piRoot = join(home, '.pi/agent')
    const managedPiDir = join(
      piRoot,
      'agentweave-packages/demo-kit-ea145bbd016606e0',
    )
    await mkdir(managedPiDir, { recursive: true })
    await writeFile(
      join(piRoot, 'settings.json'),
      JSON.stringify({ packages: [managedPiDir] }),
    )
    await writeFile(
      join(piRoot, 'AGENTS.md'),
      [
        'User rules',
        '<!-- agentweave:demo-kit:start -->',
        'Plugin rule text',
        '<!-- agentweave:demo-kit:end -->',
      ].join('\n'),
    )
    const piLedgerPath = join(distDir, 'pi.json')
    const livePiRecord = {
      owners: ['demo-kit'],
      path: managedPiDir,
      hash: 'live-managed-hash',
      origin: 'created',
    }
    await writeFile(
      piLedgerPath,
      JSON.stringify({ 'plugin:demo-kit': livePiRecord }),
    )

    const partialUninstall = await uninstallPlugin({
      pluginName: 'demo-kit',
      targets: ['pi'],
      home,
    })
    expect(partialUninstall.results[0]?.found).toBe(true)
    expect((await stat(managedPiDir)).isDirectory()).toBe(true)
    expect(JSON.parse(await readFile(piLedgerPath, 'utf8'))).toEqual({
      'plugin:demo-kit': livePiRecord,
    })

    // Once the managed directory itself is gone from disk, forceRemove cleans the stale entry
    await rm(managedPiDir, { recursive: true, force: true })
    await cleanupStaleDistributionLedger({
      home,
      targetId: 'pi',
      pluginName: 'demo-kit',
      installedPaths: [],
      forceRemove: true,
    })
    expect(JSON.parse(await readFile(piLedgerPath, 'utf8'))).toEqual({})
  })
})
