import { parseArgs } from 'node:util'

const CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  root: { type: 'string' },
  json: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  apply: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  all: { type: 'boolean' },
  skip: { type: 'boolean' },
  resource: { type: 'string', multiple: true },
  replace: { type: 'string', multiple: true },
  'clean-shared-on': { type: 'string', multiple: true },
  'clean-duplicates-on': { type: 'string', multiple: true },
  'prefer-component-on': { type: 'string', multiple: true },
  'clean-shared': { type: 'boolean' },
  'clean-duplicates': { type: 'boolean' },
  'prefer-component': { type: 'string', multiple: true },
  'replace-shared': { type: 'boolean' },
  from: { type: 'string' },
  out: { type: 'string' },
  'plugin-version': { type: 'string' },
  marketplace: { type: 'boolean' },
  'no-marketplace': { type: 'boolean' },
  pack: { type: 'boolean' },
  'pack-out': { type: 'string' },
  update: { type: 'boolean' },
  override: { type: 'string', multiple: true },
  source: { type: 'string', short: 's', multiple: true },
  mode: { type: 'string' },
  release: { type: 'boolean' },
  ref: { type: 'string' },
  asset: { type: 'string' },
  'sub-path': { type: 'string' },
  target: { type: 'string', multiple: true },
  plugin: { type: 'string', multiple: true },
  raw: { type: 'boolean' },
  kind: { type: 'string', multiple: true },
  revision: { type: 'string' },
  file: { type: 'string' },
  text: { type: 'string' },
  save: { type: 'boolean' },
  remove: { type: 'boolean' },
  clear: { type: 'boolean' },
  branch: { type: 'string' },
  conflict: { type: 'string' },
  resolve: { type: 'string', multiple: true },
  interval: { type: 'string' },
  'auto-push': { type: 'boolean' },
  'no-auto-push': { type: 'boolean' },
  'auto-sync': { type: 'boolean' },
  'no-sync': { type: 'boolean' },
  'sync-deletes': { type: 'boolean' },
  'no-sync-deletes': { type: 'boolean' },
  notify: { type: 'boolean' },
  'no-notify': { type: 'boolean' },
  'allow-secrets': { type: 'boolean' },
  'no-allow-secrets': { type: 'boolean' },
  autostart: { type: 'boolean' },
  once: { type: 'boolean' },
  'no-watch-fs': { type: 'boolean' },
} as const

const KNOWN_CLI_FLAGS = new Set(
  Object.keys(CLI_OPTIONS).map((name) => `--${name}`),
)

function normalizeDashOptionValues(rawArgs?: string[]): string[] {
  const input = rawArgs ?? process.argv.slice(2)
  const out: string[] = []
  for (let i = 0; i < input.length; i += 1) {
    const token = input[i]
    if (token === '--') {
      out.push(...input.slice(i))
      break
    }
    if (
      (token === '--text' &&
        i + 1 < input.length &&
        input[i + 1].startsWith('-') &&
        !KNOWN_CLI_FLAGS.has(input[i + 1])) ||
      (token === '--interval' &&
        i + 1 < input.length &&
        /^-\d/u.test(input[i + 1]))
    ) {
      out.push(`${token}=${input[i + 1]}`)
      i += 1
      continue
    }
    out.push(token)
  }
  return out
}

export function parseCliArgs(args?: string[]) {
  return parseArgs({
    args: normalizeDashOptionValues(args),
    allowPositionals: true,
    options: CLI_OPTIONS,
  })
}

export type CliValues = ReturnType<typeof parseCliArgs>['values']
