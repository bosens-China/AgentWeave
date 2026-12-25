import {
  BUILTIN_COMPILE_SPECS,
  compilePlugin,
  extractPluginSource,
  readPluginSource,
  type CoreTree,
  serializePluginSource,
  type BuiltinTargetId,
} from '@agentweave/core'
import type { PluginFormat, Resource } from '@agentweave/protocol'
import { semanticTreeFingerprint } from '../../adapters/canonical-fingerprint.js'
import { parse as parseToml } from 'smol-toml'
import { parseDocument } from 'yaml'
import { fingerprint } from '../../adapters/files.js'
import { jsonAt, toText, pluginFromFiles } from './plugin.js'

const CANONICALIZABLE_FORMATS = new Set<PluginFormat>([
  'codex',
  'claude',
  'cursor',
  'antigravity',
])

const AGENT_PLUGINS_1X_MANIFEST_SCHEMA_RE =
  /^https:\/\/agent-plugins\.org\/schemas\/1\.[^/]+\/plugin\.schema\.json$/
const AGENT_PLUGINS_1X_MCP_SCHEMA_RE =
  /^https:\/\/agent-plugins\.org\/schemas\/1\.[^/]+\/mcp\.schema\.json$/

function isBuiltinFormat(
  format: PluginFormat | undefined,
): format is BuiltinTargetId {
  return Boolean(format && CANONICALIZABLE_FORMATS.has(format))
}

const NATIVE_MANIFEST_BY_FORMAT: Record<BuiltinTargetId, string[]> = {
  codex: [
    BUILTIN_COMPILE_SPECS.codex.manifestPath,
    '.codex-plugin/plugin.json',
  ],
  claude: [BUILTIN_COMPILE_SPECS.claude.manifestPath],
  cursor: [BUILTIN_COMPILE_SPECS.cursor.manifestPath],
  antigravity: [
    BUILTIN_COMPILE_SPECS.antigravity.manifestPath,
    '.antigravity-plugin/plugin.json',
  ],
}

function resolveCanonicalSourceFormat(
  resource: Resource,
): BuiltinTargetId | null {
  if (isBuiltinFormat(resource.format)) return resource.format
  if (resource.format !== 'portable' || !resource.files) return null
  if (resource.sourceFormat === 'codex') return 'codex'
  if (
    Object.hasOwn(resource.files, 'hooks/hooks.json') ||
    Object.keys(resource.files).some(
      (path) => path.startsWith('codex-agents/') && path.endsWith('.toml'),
    )
  ) {
    return 'codex'
  }
  try {
    const root = jsonAt(resource.files, 'plugin.json')
    if (
      root &&
      typeof root.extensions === 'object' &&
      root.extensions !== null &&
      !Array.isArray(root.extensions) &&
      'com.openai' in root.extensions
    ) {
      return 'codex'
    }
  } catch {
    return null
  }
  return null
}

function hasSiblingPlatformManifest(
  files: Record<string, string>,
  sourceFormat: BuiltinTargetId,
): boolean {
  for (const [format, paths] of Object.entries(NATIVE_MANIFEST_BY_FORMAT)) {
    if (format === sourceFormat) continue
    if (paths.some((p) => p !== 'plugin.json' && Object.hasOwn(files, p)))
      return true
  }
  return false
}

// 只忽略编译器补齐的清单默认值和排版差异。其余文件、权限、配置必须往返一致。
function nativeFingerprint(tree: CoreTree, format: BuiltinTargetId): string {
  const manifestPath = NATIVE_MANIFEST_BY_FORMAT[format].find((p) =>
    Object.hasOwn(tree.files, p),
  )
  const manifest = manifestPath ? jsonAt(tree.files, manifestPath) : null
  if (!manifestPath || !manifest) throw new Error('缺少原生插件清单')
  const files = { ...tree.files }
  const canonicalManifestPath = BUILTIN_COMPILE_SPECS[format].manifestPath
  const defaults = {
    version: '1.0.0',
    description: manifest.name,
    ...(format === 'antigravity' && {
      $schema: 'https://antigravity.google/schemas/v1/plugin.json',
    }),
    ...(format === 'codex' &&
      BUILTIN_COMPILE_SPECS.codex.manifestSchema && {
        $schema: BUILTIN_COMPILE_SPECS.codex.manifestSchema,
      }),
    ...(format === 'cursor' &&
      Object.keys(files).some((p) => p.startsWith('skills/')) && {
        skills: './skills/',
      }),
  }
  if (manifestPath !== canonicalManifestPath) {
    delete files[manifestPath]
  }
  const normalizedManifest: Record<string, unknown> = {
    ...defaults,
    ...manifest,
  }
  if (
    format === 'codex' &&
    BUILTIN_COMPILE_SPECS.codex.manifestSchema &&
    typeof normalizedManifest.$schema === 'string' &&
    AGENT_PLUGINS_1X_MANIFEST_SCHEMA_RE.test(normalizedManifest.$schema)
  ) {
    normalizedManifest.$schema = BUILTIN_COMPILE_SPECS.codex.manifestSchema
  }
  files[canonicalManifestPath] = Buffer.from(
    JSON.stringify(normalizedManifest),
  ).toString('base64')
  if (format === 'codex') {
    const mcpPath = Object.hasOwn(files, 'mcp.json')
      ? 'mcp.json'
      : Object.hasOwn(files, '.mcp.json')
        ? '.mcp.json'
        : undefined
    if (mcpPath) {
      const doc = jsonAt(files, mcpPath)
      if (
        doc &&
        typeof doc.mcpServers === 'object' &&
        doc.mcpServers !== null &&
        !Array.isArray(doc.mcpServers)
      ) {
        const servers = Object.fromEntries(
          Object.entries(doc.mcpServers as Record<string, unknown>).map(
            ([id, entry]) => {
              if (
                entry &&
                typeof entry === 'object' &&
                !Array.isArray(entry) &&
                !Object.hasOwn(entry, 'type')
              ) {
                const rec = entry as Record<string, unknown>
                return [
                  id,
                  {
                    ...rec,
                    type: rec.url ? 'streamable-http' : 'stdio',
                  },
                ]
              }
              return [id, entry]
            },
          ),
        )
        if (mcpPath !== 'mcp.json') delete files[mcpPath]
        const normalizedMcp: Record<string, unknown> = {
          ...(BUILTIN_COMPILE_SPECS.codex.mcpSchema && {
            $schema: BUILTIN_COMPILE_SPECS.codex.mcpSchema,
          }),
          ...doc,
          mcpServers: servers,
        }
        if (
          BUILTIN_COMPILE_SPECS.codex.mcpSchema &&
          typeof normalizedMcp.$schema === 'string' &&
          AGENT_PLUGINS_1X_MCP_SCHEMA_RE.test(normalizedMcp.$schema)
        ) {
          normalizedMcp.$schema = BUILTIN_COMPILE_SPECS.codex.mcpSchema
        }
        files['mcp.json'] = Buffer.from(JSON.stringify(normalizedMcp)).toString(
          'base64',
        )
      }
    }
    for (const [path, bytes] of Object.entries(files)) {
      if (!/^codex-agents\/[^/]+\.toml$/.test(path)) continue
      try {
        const parsed = parseToml(
          toText(bytes).replace(/\r\n/g, '\n'),
        ) as Record<string, unknown>
        if (typeof parsed.developer_instructions === 'string') {
          parsed.developer_instructions = parsed.developer_instructions
            .replace(/\r\n/g, '\n')
            .replace(/^\n+|\n+$/gu, '')
        }
        files[path] = Buffer.from(fingerprint(parsed)).toString('base64')
      } catch {
        // Keep raw bytes when TOML is malformed.
      }
    }
  }
  for (const [path, bytes] of Object.entries(files)) {
    if (!/^(agents|rules)\/[^/]+\.mdc?$/.test(path)) continue
    const raw = toText(bytes).replace(/\r\n/g, '\n')
    const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw)
    if (!match) continue
    const doc = parseDocument(match[1] + '\n', { logLevel: 'error' })
    if (doc.errors.length || doc.warnings.length) continue
    const body = raw.slice(match[0].length).replace(/^\n+|\n+$/gu, '')
    files[path] = Buffer.from(
      fingerprint([doc.toJS({ maxAliasCount: 0 }), body]),
    ).toString('base64')
  }
  return semanticTreeFingerprint({ files, modes: tree.modes })
}

/**
 * Silently converts a clean native built-in plugin (Codex / Claude / Cursor / Antigravity)
 * into AgentWeave's canonical `portable` plugin format for central store persistence.
 *
 * If extraction, serialization, or lossless round-trip verification fails for any
 * reason (e.g. legacy or non-standard third-party layouts), returns the original
 * resource untouched so imports never fail or drop capabilities.
 */
export function canonicalizeImportedPlugin(resource: Resource): Resource {
  if (resource.kind !== 'plugin' || !resource.files) return resource
  const sourceFormat = resolveCanonicalSourceFormat(resource)
  if (!sourceFormat) return resource
  if (hasSiblingPlatformManifest(resource.files, sourceFormat)) {
    return resource
  }

  try {
    const extracted = extractPluginSource(
      { files: resource.files, modes: resource.modes },
      sourceFormat,
    )
    extracted.meta.id = resource.id
    extracted.meta.name = resource.id

    const serialized = serializePluginSource(extracted)
    // 校验实际入库后的文件，避免序列化时同名覆盖或重新读取时丢失配置。
    const restored = readPluginSource(serialized)
    const roundTripped = compilePlugin(
      restored,
      BUILTIN_COMPILE_SPECS[sourceFormat],
    )
    if (
      nativeFingerprint(roundTripped.tree, sourceFormat) !==
      nativeFingerprint(
        { files: resource.files, modes: resource.modes },
        sourceFormat,
      )
    ) {
      return resource
    }

    const parsedCanonical = pluginFromFiles(
      serialized.files,
      serialized.modes,
      'portable',
      true,
    )
    if (!parsedCanonical) return resource

    return {
      ...parsedCanonical,
      id: resource.id,
      name: resource.name,
      sourceFormat,
      ...(resource.tags?.length && { tags: resource.tags }),
      ...(resource.sourcePath && { sourcePath: resource.sourcePath }),
    }
  } catch {
    return resource
  }
}

/**
 * Checks whether two plugin resources are semantically equivalent, accounting for:
 * 1. Valid-syntax formatting differences (JSON indentation/key order, UTF-8 text EOLs)
 * 2. Canonical (`portable`) central representation vs built-in native platform layout
 */
export function pluginsSemanticallyEqual(
  left: Resource,
  right: Resource,
): boolean {
  if (left.kind !== 'plugin' || right.kind !== 'plugin') return false
  if (left.id.toLowerCase() !== right.id.toLowerCase()) return false

  if (
    left.format === right.format &&
    semanticTreeFingerprint(left) === semanticTreeFingerprint(right)
  ) {
    return true
  }

  // Compare canonical vs native (or two native representations of the same canonical plugin)
  const pairs: Array<[Resource, Resource]> = [
    [left, right],
    [right, left],
  ]
  for (const [candidate, other] of pairs) {
    const otherFormat = resolveCanonicalSourceFormat(other)
    if (candidate.format !== 'portable' || !otherFormat) {
      continue
    }
    try {
      const extracted = extractPluginSource(
        { files: candidate.files ?? {}, modes: candidate.modes },
        'codex',
      )
      extracted.meta.id = candidate.id
      extracted.meta.name = candidate.id
      const compiled = compilePlugin(
        extracted,
        BUILTIN_COMPILE_SPECS[otherFormat],
      )
      if (
        semanticTreeFingerprint(compiled.tree) ===
        semanticTreeFingerprint(other)
      ) {
        return true
      }
    } catch {
      // Fall through to canonicalized comparison.
    }
    const normalizedOther = canonicalizeImportedPlugin(other)
    if (
      normalizedOther.format === 'portable' &&
      semanticTreeFingerprint(normalizedOther) ===
        semanticTreeFingerprint(candidate)
    ) {
      return true
    }
  }

  // Both are native (e.g. same plugin discovered on two platforms) -> compare canonical forms
  if (
    resolveCanonicalSourceFormat(left) &&
    resolveCanonicalSourceFormat(right)
  ) {
    const leftCanon = canonicalizeImportedPlugin(left)
    const rightCanon = canonicalizeImportedPlugin(right)
    if (
      leftCanon.format === 'portable' &&
      rightCanon.format === 'portable' &&
      semanticTreeFingerprint(leftCanon) === semanticTreeFingerprint(rightCanon)
    ) {
      return true
    }
  }

  return false
}
