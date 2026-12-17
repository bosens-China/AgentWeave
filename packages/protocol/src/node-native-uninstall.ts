import { readdir, readFile, rm, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AdapterUninstallResult } from './adapter.js'
import { execFileCrossPlatform, formatExecErrorDetail } from './node-exec.js'
import {
  assertSafePluginName,
  findExecutableInPath,
  removeInstructionBlockFromFiles,
} from './node-uninstall.js'

const CODEX_PROTECTED_MARKETS = new Set([
  'openai-bundled',
  'openai-primary-runtime',
])
const CLAUDE_PROTECTED_MARKETS = new Set(['builtin', 'synced'])
const AGENTWEAVE_MARKET_RE = /^agentweave-[a-z0-9._-]+-[a-f0-9]{16,24}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

  let rawJson: string
  try {
    rawJson = await readFile(
      join(targetRoot, 'plugins/installed_plugins.json'),
      'utf8',
    )
  } catch {
    return []
  }
  let registry: unknown
  try {
    registry = JSON.parse(rawJson)
  } catch {
    return []
  }
  const plugins =
    isRecord(registry) && isRecord(registry.plugins) ? registry.plugins : {}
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

async function listAgentWeaveMarkets(
  targetRoot: string,
  pluginName: string,
): Promise<string[]> {
  const marketsDir = join(targetRoot, 'plugins/agentweave-marketplaces')
  const prefix = `agentweave-${pluginName.toLowerCase().slice(0, 36)}-`
  try {
    const entries = await readdir(marketsDir, { withFileTypes: true })
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name.startsWith(prefix) &&
          AGENTWEAVE_MARKET_RE.test(entry.name),
      )
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

export async function uninstallNativeCliPlugin(options: {
  cli: 'codex' | 'claude'
  targetName: string
  targetRoot: string
  instructionFiles: string[]
  home: string
  pluginName: string
  dryRun: boolean
  mode?: 'inspect' | 'uninstall'
}): Promise<AdapterUninstallResult> {
  const { cli, targetName, targetRoot, instructionFiles, home, dryRun } =
    options
  const pluginName = assertSafePluginName(options.pluginName)
  const existing = await listExistingNativePlugins(cli, targetRoot, pluginName)
  const staleMarkets = await listAgentWeaveMarkets(targetRoot, pluginName)
  // Always inspect instruction blocks in dryRun mode first so native CLI errors
  // never leave the plugin installed without its rules.
  const blockPreview = await removeInstructionBlockFromFiles(
    instructionFiles,
    pluginName,
    true,
  )

  const paths = [...blockPreview.paths]
  const warnings = [...blockPreview.warnings]
  const removedItems = [...blockPreview.removedItems]
  const hasNative = existing.length > 0 || staleMarkets.length > 0

  if (!hasNative) {
    if (!dryRun && blockPreview.found) {
      await removeInstructionBlockFromFiles(instructionFiles, pluginName, false)
    }
    return {
      found: blockPreview.found,
      paths,
      warnings,
      removedItems,
    }
  }

  for (const item of existing) {
    removedItems.unshift(`原生插件 ${item.nativeId}`)
    if (AGENTWEAVE_MARKET_RE.test(item.market)) {
      const marketDir = join(
        targetRoot,
        'plugins/agentweave-marketplaces',
        item.market,
      )
      if (!paths.includes(marketDir)) paths.push(marketDir)
    } else {
      const targetMarker =
        cli === 'codex'
          ? join(targetRoot, 'config.toml')
          : join(targetRoot, 'plugins/installed_plugins.json')
      if (!paths.includes(targetMarker)) paths.push(targetMarker)
    }
  }
  for (const market of staleMarkets) {
    const marketDir = join(
      targetRoot,
      'plugins/agentweave-marketplaces',
      market,
    )
    if (!paths.includes(marketDir)) paths.push(marketDir)
  }

  if (dryRun && options.mode === 'inspect') {
    return {
      found: true,
      paths,
      warnings,
      removedItems,
    }
  }

  const binary = await findExecutableInPath([cli], home)
  if (dryRun) {
    if (existing.length && !binary) {
      warnings.push(
        `未在 PATH 中找到 ${cli} 命令，实际卸载前请先安装 ${targetName} CLI`,
      )
    }
    return {
      found: true,
      paths,
      warnings,
      removedItems,
    }
  }

  if (existing.length && !binary) {
    throw new Error(
      `未找到 ${targetName} 命令行程序（${cli}），无法执行原生插件卸载`,
    )
  }

  const envKey = cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const env = {
    ...process.env,
    HOME: resolve(home),
    USERPROFILE: resolve(home),
    [envKey]: targetRoot,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    CI: '1',
  }
  const run = async (args: string[]) => {
    try {
      return await execFileCrossPlatform(binary!, ['plugin', ...args], {
        cwd: resolve(home),
        env,
        timeout: 45_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      })
    } catch (error) {
      const detail = formatExecErrorDetail(error)
      throw new Error(
        `${targetName} 原生插件卸载命令执行失败（${cli} plugin ${args.slice(0, 2).join(' ')}）：${detail}`,
        { cause: error },
      )
    }
  }

  const marketsToClean = new Set<string>(staleMarkets)
  for (const item of existing) {
    await run(
      cli === 'codex'
        ? ['remove', item.nativeId, '--json']
        : ['uninstall', item.nativeId, '--scope', 'user'],
    )
    if (AGENTWEAVE_MARKET_RE.test(item.market)) {
      marketsToClean.add(item.market)
    }
  }

  for (const market of marketsToClean) {
    if (binary) {
      await run([
        'marketplace',
        'remove',
        market,
        ...(cli === 'codex' ? ['--json'] : []),
      ]).catch(() => {})
    }
    const marketDir = join(
      targetRoot,
      'plugins/agentweave-marketplaces',
      market,
    )
    await rm(marketDir, { recursive: true, force: true }).catch(() => {})
    if (cli === 'codex') {
      await removeDirIfEmpty(join(targetRoot, 'plugins/cache', market))
    }
  }

  if (blockPreview.found) {
    await removeInstructionBlockFromFiles(instructionFiles, pluginName, false)
  }

  return {
    found: true,
    paths,
    warnings,
    removedItems,
  }
}
