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
import { parseDocument } from 'yaml'
import { fingerprint } from '../../adapters/files.js'
import { jsonAt, toText, pluginFromFiles } from './plugin.js'

const CANONICALIZABLE_FORMATS = new Set<PluginFormat>([
  'codex',
  'claude',
  'cursor',
  'antigravity',
])

function isBuiltinFormat(
  format: PluginFormat | undefined,
): format is BuiltinTargetId {
  return Boolean(format && CANONICALIZABLE_FORMATS.has(format))
}

const NATIVE_MANIFEST_BY_FORMAT: Record<BuiltinTargetId, string[]> = {
  codex: ['.codex-plugin/plugin.json'],
  claude: ['.claude-plugin/plugin.json'],
  cursor: ['.cursor-plugin/plugin.json'],
  antigravity: [],
}

function hasSiblingPlatformManifest(
  files: Record<string, string>,
  sourceFormat: BuiltinTargetId,
): boolean {
  for (const [format, paths] of Object.entries(NATIVE_MANIFEST_BY_FORMAT)) {
    if (format === sourceFormat) continue
    if (paths.some((p) => Object.hasOwn(files, p))) return true
  }
  return false
}

// 只忽略编译器补齐的清单默认值和排版差异。其余文件、权限、配置必须往返一致。
function nativeFingerprint(tree: CoreTree, format: BuiltinTargetId): string {
  const manifestPath = NATIVE_MANIFEST_BY_FORMAT[format][0] ?? 'plugin.json'
  const manifest = jsonAt(tree.files, manifestPath)
  if (!manifest) throw new Error('缺少原生插件清单')
  const files = { ...tree.files }
  const defaults = {
    version: '1.0.0',
    description: manifest.name,
    ...(format === 'cursor' &&
      Object.keys(files).some((p) => p.startsWith('skills/')) && {
        skills: './skills/',
      }),
  }
  files[manifestPath] = Buffer.from(
    JSON.stringify({ ...defaults, ...manifest }),
  ).toString('base64')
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
  if (!isBuiltinFormat(resource.format)) return resource
  const sourceFormat = resource.format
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
    if (candidate.format !== 'portable' || !isBuiltinFormat(other.format)) {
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
        BUILTIN_COMPILE_SPECS[other.format],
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
  if (isBuiltinFormat(left.format) && isBuiltinFormat(right.format)) {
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
