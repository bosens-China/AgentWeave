import type {
  PortableHookEvent,
  StandardHookHandler,
  StandardHooksConfig,
} from '@agentweave/protocol'
import { posix } from 'node:path'
import type { CoreTree, PluginMcpEntry, PluginSource } from '../types.js'

export {
  applyImportExclude,
  applyImportFilter,
  applyImportInclude,
} from './filter.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function collectAssetDirs(assetPaths: Iterable<string>): Set<string> {
  const dirs = new Set<string>()
  for (const rel of assetPaths) {
    let dir = posix.dirname(rel)
    while (dir && dir !== '.') {
      dirs.add(dir)
      dir = posix.dirname(dir)
    }
  }
  return dirs
}

function rewriteTokenString(
  raw: string,
  moduleRoot: string,
  namespace: string,
  assetPaths: ReadonlySet<string>,
  assetDirs: ReadonlySet<string>,
  options?: { isCwd?: boolean; allowShellDotSlash?: boolean },
): string {
  const isKnownAssetRel = (rel: string): boolean => {
    const clean = rel.replace(/\/+$/u, '')
    return Boolean(clean && (assetPaths.has(clean) || assetDirs.has(clean)))
  }

  let text = raw.replace(
    /\$\{PLUGIN_DATA\}(?![A-Za-z0-9_])/gu,
    `\${PLUGIN_DATA}/${namespace}`,
  )
  text = text.replace(
    /\$\{(?:CLAUDE_|CURSOR_)?PLUGIN_ROOT\}(?![A-Za-z0-9_])(\/\.agentweave-runtime(?=\/|[\s"'`]|$))?/gu,
    (_full, runtimeSuffix?: string) =>
      runtimeSuffix
        ? `\${PLUGIN_ROOT}/.agentweave-runtime/${moduleRoot}`
        : `\${PLUGIN_ROOT}/${moduleRoot}`,
  )

  if (options?.isCwd) {
    const trimmed = text.trim()
    if (trimmed === '.' || trimmed === './') {
      return `\${PLUGIN_ROOT}/${moduleRoot}`
    }
    if (trimmed.startsWith('./')) {
      const cleanRel = trimmed.slice(2).replace(/\/+$/u, '')
      if (isKnownAssetRel(cleanRel)) {
        return `\${PLUGIN_ROOT}/${moduleRoot}/${cleanRel}`
      }
      return text
    }
    if (assetDirs.has(trimmed.replace(/\/+$/u, ''))) {
      return `\${PLUGIN_ROOT}/${moduleRoot}/${trimmed.replace(/\/+$/u, '')}`
    }
    return text
  }

  if (text.startsWith('./') && !text.includes(' ')) {
    const cleanRel = text.slice(2)
    if (isKnownAssetRel(cleanRel)) {
      return `\${PLUGIN_ROOT}/${moduleRoot}/${cleanRel}`
    }
  }
  if (assetPaths.has(text)) {
    return `\${PLUGIN_ROOT}/${moduleRoot}/${text}`
  }

  if (options?.allowShellDotSlash) {
    text = text.replace(
      /(^|[\s"'])\.\/([^\s"'`]+)/gu,
      (full, prefix: string, rel: string) =>
        isKnownAssetRel(rel)
          ? `${prefix}\${PLUGIN_ROOT}/${moduleRoot}/${rel}`
          : full,
    )
  }
  return text
}

function rewriteMcpValueDeep(
  value: unknown,
  moduleRoot: string,
  namespace: string,
  assetPaths: ReadonlySet<string>,
  assetDirs: ReadonlySet<string>,
  parentKey?: string,
): unknown {
  if (typeof value === 'string') {
    if (
      parentKey === 'bearerTokenEnvVar' ||
      parentKey === 'bearer_token_env_var'
    ) {
      return value
    }
    return rewriteTokenString(
      value,
      moduleRoot,
      namespace,
      assetPaths,
      assetDirs,
      { isCwd: parentKey === 'cwd' },
    )
  }
  if (Array.isArray(value)) {
    if (parentKey === 'envVars' || parentKey === 'env_vars') return [...value]
    return value.map((item) =>
      rewriteMcpValueDeep(item, moduleRoot, namespace, assetPaths, assetDirs),
    )
  }
  if (isRecord(value)) {
    if (parentKey === 'envHeaders' || parentKey === 'env_http_headers') {
      return { ...value }
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = rewriteMcpValueDeep(
        v,
        moduleRoot,
        namespace,
        assetPaths,
        assetDirs,
        k,
      )
    }
    return out
  }
  return value
}

export function isolateUpstreamSource(
  source: PluginSource,
  namespace: string,
): PluginSource {
  const moduleRoot = `_modules/${namespace}`
  const assetFiles = source.assets?.files ?? {}
  const assetModes = source.assets?.modes ?? {}
  const assetPaths = new Set(Object.keys(assetFiles))
  const assetDirs = collectAssetDirs(assetPaths)

  let isolatedAssets: CoreTree | undefined
  if (assetPaths.size > 0) {
    const files: Record<string, string> = {}
    const modes: Record<string, number> = {}
    for (const [rel, data] of Object.entries(assetFiles)) {
      files[`${moduleRoot}/${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(assetModes)) {
      modes[`${moduleRoot}/${rel}`] = mode
    }
    isolatedAssets = Object.keys(modes).length ? { files, modes } : { files }
  }

  const isolatedMcps: PluginMcpEntry[] = source.mcps.map((entry) => ({
    id: entry.id,
    config: rewriteMcpValueDeep(
      entry.config,
      moduleRoot,
      namespace,
      assetPaths,
      assetDirs,
    ) as Record<string, unknown>,
  }))

  let isolatedHooks: StandardHooksConfig | undefined
  if (source.hooks) {
    const nextHooks: StandardHooksConfig['hooks'] = {}
    for (const [event, handlers] of Object.entries(source.hooks.hooks) as Array<
      [PortableHookEvent, StandardHookHandler[]]
    >) {
      if (!handlers?.length) continue
      nextHooks[event] = handlers.map((handler) => ({
        ...handler,
        command: rewriteTokenString(
          handler.command,
          moduleRoot,
          namespace,
          assetPaths,
          assetDirs,
          { allowShellDotSlash: true },
        ),
        ...(handler.args && {
          args: handler.args.map((arg) =>
            rewriteTokenString(
              arg,
              moduleRoot,
              namespace,
              assetPaths,
              assetDirs,
            ),
          ),
        }),
      }))
    }
    if (Object.keys(nextHooks).length) {
      isolatedHooks = {
        ...(source.hooks.description && {
          description: source.hooks.description,
        }),
        hooks: nextHooks,
      }
    }
  }

  return {
    ...source,
    mcps: isolatedMcps,
    ...(isolatedHooks ? { hooks: isolatedHooks } : { hooks: undefined }),
    ...(isolatedAssets ? { assets: isolatedAssets } : { assets: undefined }),
  }
}
