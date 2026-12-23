import {
  execFileCrossPlatform,
  formatExecErrorDetail,
} from '@agentweave/protocol/node'
import { readdir, readFile, rm, rmdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  findExecutable,
  resolveBuiltinTargetRoot,
  resolveSafeHomePath,
  resolveSafeTargetPath,
} from './detect.js'
import { isRecord, readJsonObjectOrEmpty } from './json.js'
import { hashSnapshot, readLocalTreeSafe, writeTreeFiles } from './snapshot.js'

const CODEX_PROTECTED_MARKETS = new Set([
  'openai-bundled',
  'openai-primary-runtime',
])
const CLAUDE_PROTECTED_MARKETS = new Set(['builtin', 'synced'])
const AGENTWEAVE_MARKET_RE = /^agentweave-[a-z0-9._-]+-[a-f0-9]{16,24}$/

type ExistingNativePlugin = {
  nativeId: string
  market: string
}

async function listExistingNativePlugins(
  cli: 'codex' | 'claude',
  targetRoot: string,
  pluginName: string,
): Promise<ExistingNativePlugin[]> {
  const targetLower = pluginName.toLowerCase()
  const found: ExistingNativePlugin[] = []
  const seen = new Set<string>()

  if (cli === 'codex') {
    let raw: string
    try {
      raw = await readFile(join(targetRoot, 'config.toml'), 'utf8')
    } catch {
      return []
    }
    for (const line of raw.split(/\r?\n/u)) {
      const match =
        /^\s*\[\s*plugins\s*\.\s*(?:"([^"]+)"|'([^']+)'|([^\s\]#]+))\s*\](?:\s*#.*)?$/u.exec(
          line,
        )
      if (!match) continue
      const nativeId = match[1] ?? match[2] ?? match[3]
      if (!nativeId || seen.has(nativeId)) continue
      const parts = nativeId.split('@')
      if (parts.length !== 2 || !parts[0] || !parts[1]) continue
      const [id, market] = parts
      if (id.toLowerCase() !== targetLower) continue
      if (CODEX_PROTECTED_MARKETS.has(market)) continue
      seen.add(nativeId)
      found.push({ nativeId, market })
    }
    return found
  }

  let registry: Record<string, unknown>
  try {
    registry = await readJsonObjectOrEmpty(
      join(targetRoot, 'plugins/installed_plugins.json'),
    )
  } catch {
    return []
  }
  const plugins = isRecord(registry.plugins) ? registry.plugins : {}
  for (const [nativeId, versions] of Object.entries(plugins)) {
    if (!Array.isArray(versions)) continue
    const hasUserScope = versions.some(
      (item) => isRecord(item) && item.scope === 'user',
    )
    if (!hasUserScope || seen.has(nativeId)) continue
    const parts = nativeId.split('@')
    if (parts.length !== 2 || !parts[0] || !parts[1]) continue
    const [id, market] = parts
    if (id.toLowerCase() !== targetLower) continue
    if (CLAUDE_PROTECTED_MARKETS.has(market)) continue
    seen.add(nativeId)
    found.push({ nativeId, market })
  }
  return found
}

async function listStaleAgentWeaveMarkets(
  targetRoot: string,
  pluginName: string,
  currentMarket: string,
): Promise<string[]> {
  const marketsDir = join(targetRoot, 'plugins/agentweave-marketplaces')
  const prefix = `agentweave-${pluginName.toLowerCase().slice(0, 36)}-`
  try {
    const entries = await readdir(marketsDir, { withFileTypes: true })
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name !== currentMarket &&
          entry.name.startsWith(prefix) &&
          AGENTWEAVE_MARKET_RE.test(entry.name),
      )
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

async function removeDirIfEmpty(dirPath: string): Promise<void> {
  try {
    const entries = await readdir(dirPath)
    if (entries.length === 0) {
      await rmdir(dirPath)
    }
  } catch {
    // Ignore missing or non-empty directories.
  }
}

function isInsideHome(home: string, targetRoot: string): boolean {
  const rel = relative(resolve(home), resolve(targetRoot))
  return Boolean(
    rel && rel !== '.' && !rel.startsWith('..') && !isAbsolute(rel),
  )
}

async function resolveSafeMarketRoot(
  home: string,
  targetRoot: string,
  market: string,
  pluginName: string,
  label: string,
): Promise<string> {
  if (
    !/^[A-Za-z0-9._-]+$/u.test(pluginName) ||
    pluginName === '.' ||
    pluginName === '..'
  ) {
    throw new Error(`插件名称包含非法路径字符：${pluginName}`)
  }
  const relMarket = join('plugins/agentweave-marketplaces', market)
  if (isInsideHome(home, targetRoot)) {
    return resolveSafeHomePath(
      home,
      join(targetRoot, relMarket),
      pluginName,
      label,
    )
  }
  return resolveSafeTargetPath(targetRoot, relMarket, label)
}

export async function executeNativeCliStep(options: {
  cli: 'codex' | 'claude'
  home: string
  pluginName: string
  builtDir: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[]; filesWritten: number }> {
  const { cli, home, pluginName, builtDir, dryRun } = options
  const targetName = cli === 'codex' ? 'Codex' : 'Claude Code'
  const targetRoot = await resolveBuiltinTargetRoot(cli, home)
  const snapshot = await readLocalTreeSafe(builtDir)
  if (cli === 'codex') {
    for (const rel of Object.keys(snapshot.files)) {
      if (!rel.startsWith('codex-agents/')) continue
      delete snapshot.files[rel]
      delete snapshot.modes[rel]
    }
  }
  const binary = await findExecutable([cli], home)
  const market = `agentweave-${pluginName.toLowerCase().slice(0, 36)}-${hashSnapshot(snapshot).slice(0, 16)}`
  const marketRoot = await resolveSafeMarketRoot(
    home,
    targetRoot,
    market,
    pluginName,
    'native-cli.marketplace',
  )

  if (dryRun) {
    return {
      paths: [marketRoot],
      warnings: binary
        ? []
        : [
            `未在 PATH 中找到 ${cli} 命令，实际安装前请先安装 ${targetName} CLI`,
          ],
      filesWritten: Object.keys(snapshot.files).length,
    }
  }

  if (!binary) {
    throw new Error(
      `未找到 ${targetName} 命令行程序（${cli}），无法执行原生插件安装`,
    )
  }

  const nativeId = `${pluginName}@${market}`
  const allExisting = await listExistingNativePlugins(
    cli,
    targetRoot,
    pluginName,
  )
  const alreadyInstalled = allExisting.some(
    (item) => item.nativeId === nativeId,
  )
  const previousInstalls = allExisting.filter(
    (item) => item.nativeId !== nativeId,
  )
  const createdNewMarket = !(await stat(marketRoot)
    .then(() => true)
    .catch(() => false))
  const cacheExists = await stat(
    join(targetRoot, 'plugins/cache', market, pluginName),
  )
    .then((info) => info.isDirectory())
    .catch(() => false)

  if (!alreadyInstalled || createdNewMarket || !cacheExists) {
    const pluginRel = `plugins/${pluginName}`
    const bundleFiles: Record<string, Buffer> = {}
    const bundleModes: Record<string, number> = {}
    for (const [rel, data] of Object.entries(snapshot.files)) {
      bundleFiles[`${pluginRel}/${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(snapshot.modes)) {
      bundleModes[`${pluginRel}/${rel}`] = mode
    }
    if (cli === 'codex') {
      if (
        Object.hasOwn(snapshot.files, 'plugin.json') &&
        !Object.hasOwn(snapshot.files, '.codex-plugin/plugin.json')
      ) {
        bundleFiles[`${pluginRel}/.codex-plugin/plugin.json`] =
          snapshot.files['plugin.json']
      }
      bundleFiles['.agents/plugins/marketplace.json'] = Buffer.from(
        `${JSON.stringify(
          {
            name: market,
            interface: { displayName: `AgentWeave · ${pluginName}` },
            plugins: [
              {
                name: pluginName,
                source: { source: 'local', path: `./${pluginRel}` },
                policy: {
                  installation: 'AVAILABLE',
                  authentication: 'ON_INSTALL',
                },
              },
            ],
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
    } else {
      bundleFiles['.claude-plugin/marketplace.json'] = Buffer.from(
        `${JSON.stringify(
          {
            name: market,
            owner: { name: 'AgentWeave' },
            plugins: [{ name: pluginName, source: `./${pluginRel}` }],
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
    }

    await writeTreeFiles(
      marketRoot,
      { files: bundleFiles, modes: bundleModes },
      { home },
    )
  }

  const envKey = cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    [envKey]: targetRoot,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    CI: '1',
  }
  const run = async (args: string[]) => {
    try {
      return await execFileCrossPlatform(binary, ['plugin', ...args], {
        cwd: home,
        env,
        timeout: 45_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      })
    } catch (error) {
      const detail = formatExecErrorDetail(error)
      throw new Error(
        `${targetName} 原生插件命令执行失败（${cli} plugin ${args.slice(0, 2).join(' ')}）：${detail}`,
        { cause: error },
      )
    }
  }
  const uninstall = (id: string) =>
    run(
      cli === 'codex'
        ? ['remove', id, '--json']
        : ['uninstall', id, '--scope', 'user'],
    )
  const removeMarketplace = (name: string) =>
    run(['marketplace', 'remove', name, ...(cli === 'codex' ? ['--json'] : [])])

  if (!alreadyInstalled || createdNewMarket || !cacheExists) {
    let registered = false
    let installed = false
    try {
      await run([
        'marketplace',
        'add',
        marketRoot,
        ...(cli === 'codex' ? ['--json'] : []),
      ])
      registered = true
      await run(
        cli === 'codex'
          ? ['add', nativeId, '--json']
          : ['install', nativeId, '--scope', 'user'],
      )
      installed = true
    } catch (error) {
      if (installed) {
        await uninstall(nativeId).catch(() => {})
      }
      if (registered && createdNewMarket) {
        await removeMarketplace(market).catch(() => {})
      }
      if (createdNewMarket) {
        await rm(marketRoot, { recursive: true, force: true }).catch(() => {})
      }
      throw error
    }
  }

  // Upgrade cleanup: remove previous installations of the same plugin and stale AgentWeave marketplaces.
  const warnings: string[] = []
  const marketsToClean = new Set<string>()
  for (const prev of previousInstalls) {
    try {
      await uninstall(prev.nativeId)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warnings.push(`移除旧版插件 ${prev.nativeId} 失败：${msg}`)
    }
    if (AGENTWEAVE_MARKET_RE.test(prev.market)) {
      marketsToClean.add(prev.market)
    }
  }
  for (const staleMarket of await listStaleAgentWeaveMarkets(
    targetRoot,
    pluginName,
    market,
  )) {
    marketsToClean.add(staleMarket)
  }
  for (const oldMarket of marketsToClean) {
    await removeMarketplace(oldMarket).catch(() => {})
    const oldMarketDir = await resolveSafeMarketRoot(
      home,
      targetRoot,
      oldMarket,
      pluginName,
      'native-cli.cleanup-marketplace',
    )
    await rm(oldMarketDir, { recursive: true, force: true }).catch(() => {})
    if (cli === 'codex') {
      await removeDirIfEmpty(join(targetRoot, 'plugins/cache', oldMarket))
    }
  }

  return {
    paths: [marketRoot],
    warnings,
    filesWritten: Object.keys(snapshot.files).length,
  }
}
