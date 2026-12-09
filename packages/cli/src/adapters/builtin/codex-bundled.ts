import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { object, validFilePath } from '../files.js'

export const codexBuiltinMarkets = [
  'openai-bundled',
  'openai-primary-runtime',
] as const
export type CodexBuiltinMarket = (typeof codexBuiltinMarkets)[number]
export const isCodexBuiltinMarket = (
  market: string,
): market is CodexBuiltinMarket =>
  (codexBuiltinMarkets as readonly string[]).includes(market)

// Codex materializes its bundled/runtime marketplaces under CODEX_HOME or ~/.cache/codex-runtimes.
// A user marketplace with the same name but a different configured source is a regular marketplace.
export async function codexBundledPackages(
  market: CodexBuiltinMarket,
  root: string,
  home: string,
  marketplaces: unknown,
): Promise<Map<string, string> | null> {
  const defaultDirectory =
    market === 'openai-primary-runtime'
      ? join(
          home,
          '.cache',
          'codex-runtimes',
          'codex-primary-runtime',
          'plugins',
          market,
        )
      : join(root, '.tmp', 'bundled-marketplaces', market)
  let directory = defaultDirectory
  const registration = object(marketplaces) ? marketplaces[market] : undefined
  if (registration !== undefined) {
    if (!object(registration) || typeof registration.source !== 'string')
      return null
    if (
      registration.source_type !== 'local' ||
      !isAbsolute(registration.source)
    )
      return new Map()
    const trusted = [
      defaultDirectory,
      join(root, '.tmp', 'bundled-marketplaces', market),
    ]
    if (process.platform === 'darwin') {
      for (const parent of ['/Applications', join(home, 'Applications')]) {
        for (const app of ['ChatGPT.app', 'Codex.app'])
          trusted.push(join(parent, app, 'Contents/Resources/plugins', market))
      }
    }
    const source = registration.source
    const match = trusted.find((path) => relative(source, path) === '')
    if (!match) return new Map()
    directory = match
  }
  const catalogPath = join(directory, '.agents', 'plugins', 'marketplace.json')
  try {
    const catalog: unknown = JSON.parse(await readFile(catalogPath, 'utf8'))
    if (
      !object(catalog) ||
      catalog.name !== market ||
      !Array.isArray(catalog.plugins)
    )
      return null
    const packages = new Map<string, string>()
    for (const entry of catalog.plugins) {
      if (!object(entry) || typeof entry.name !== 'string') return null
      if (
        object(entry.source) &&
        entry.source.source === 'local' &&
        typeof entry.source.path === 'string'
      ) {
        const path = entry.source.path.replace(/^\.\//, '')
        if (!validFilePath(path)) return null
        packages.set(entry.name, join(directory, path))
      }
    }
    return packages
  } catch {
    return null
  }
}
