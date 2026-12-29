import type { PluginCapability, Resource } from '@agentweave/protocol'
import { object } from '../adapters/files.js'

const CAPABILITY_ORDER: readonly PluginCapability[] = [
  'skills',
  'mcp',
  'hooks',
  'rules',
  'agents',
  'commands',
  'pi-extension',
]

const MANIFEST_PATHS = [
  '.codex-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  '.antigravity-plugin/plugin.json',
  'plugin.json',
] as const

const OVERLAY_PREFIX_RE = /^\.(codex|claude|cursor|antigravity|pi)\//u
const PI_EXT_RE = /^(?:\.pi\/)?extensions\/.+\.(?:ts|mts|cts|js|mjs|cjs)$/iu

function decodeJson(
  encoded: string | undefined,
): Record<string, unknown> | null {
  if (!encoded) return null
  try {
    const raw = Buffer.from(encoded, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/u, '')
    const parsed: unknown = JSON.parse(raw)
    return object(parsed) ? parsed : null
  } catch {
    return null
  }
}

const normRel = (raw: string) =>
  raw.trim().replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')

function hookJsonHasEntries(doc: Record<string, unknown>): boolean {
  if (object(doc.hooks)) {
    return Object.values(doc.hooks).some(
      (v) =>
        (Array.isArray(v) && v.length > 0) ||
        (object(v) && Object.keys(v).length > 0),
    )
  }
  return Object.entries(doc).some(
    ([k, v]) =>
      !['$schema', 'version', 'description'].includes(k) &&
      object(v) &&
      Object.entries(v).some(
        ([ik, iv]) =>
          ik !== 'enabled' &&
          ik !== 'description' &&
          Array.isArray(iv) &&
          iv.length > 0,
      ),
  )
}

export function sortCapabilities(
  caps: Iterable<PluginCapability>,
): PluginCapability[] {
  const set = new Set(caps)
  return CAPABILITY_ORDER.filter((cap) => set.has(cap))
}

function manifestPathForTarget(targetId: string): string {
  switch (targetId) {
    case 'codex':
      return '.codex-plugin/plugin.json'
    case 'claude':
      return '.claude-plugin/plugin.json'
    case 'cursor':
      return '.cursor-plugin/plugin.json'
    case 'antigravity':
      return '.antigravity-plugin/plugin.json'
    default:
      return `.${targetId}-plugin/plugin.json`
  }
}

function collectDeclaredHookPaths(
  files: Record<string, string>,
  fileKeys: string[],
  targetId?: string,
): { hasInlineHooks: boolean; hookPaths: string[] } {
  if (targetId === 'pi') return { hasInlineHooks: false, hookPaths: [] }

  const hookPaths = new Set<string>()
  let hasInlineHooks = false

  const addIfActive = (rel: string) => {
    const parsed = decodeJson(files[rel])
    if (!parsed || hookJsonHasEntries(parsed)) hookPaths.add(rel)
  }

  const inspectDecl = (decl: unknown) => {
    for (const item of Array.isArray(decl) ? decl : [decl]) {
      if (typeof item === 'string' && item.trim()) {
        const rel = normRel(item)
        if (!rel) continue
        if (Object.hasOwn(files, rel)) {
          addIfActive(rel)
        } else {
          const under = fileKeys.filter((k) => k.startsWith(`${rel}/`))
          for (const p of under.length ? under : [rel]) hookPaths.add(p)
        }
      } else if (object(item) && Object.keys(item).length > 0) {
        hasInlineHooks = true
      }
    }
  }

  const manifestPaths: readonly string[] = targetId
    ? targetId === 'antigravity'
      ? ['.antigravity-plugin/plugin.json', 'plugin.json']
      : [manifestPathForTarget(targetId)]
    : MANIFEST_PATHS

  for (const path of manifestPaths) {
    const manifest = decodeJson(files[path])
    if (!manifest) continue
    if (manifest.hooks !== undefined) inspectDecl(manifest.hooks)
    if (!targetId || targetId === 'codex') {
      const openaiExt = object(manifest.extensions)
        ? manifest.extensions['com.openai']
        : undefined
      if (object(openaiExt) && openaiExt.hooks !== undefined) {
        inspectDecl(openaiExt.hooks)
      }
    }
  }

  const standardPaths =
    targetId === 'cursor'
      ? ['hooks/hooks.json']
      : targetId === 'antigravity'
        ? ['hooks.json']
        : ['hooks.json', 'hooks/hooks.json']

  for (const p of standardPaths) {
    if (Object.hasOwn(files, p)) addIfActive(p)
  }

  return { hasInlineHooks, hookPaths: [...hookPaths].sort() }
}

function hasPiExtension(
  files: Record<string, string>,
  fileKeys: string[],
): boolean {
  const pkg = decodeJson(files['package.json'])
  if (pkg && object(pkg.pi) && Array.isArray(pkg.pi.extensions)) {
    for (const item of pkg.pi.extensions) {
      if (typeof item !== 'string') continue
      const rel = normRel(item)
      if (rel && fileKeys.some((k) => k === rel || k.startsWith(`${rel}/`))) {
        return true
      }
    }
  }
  return fileKeys.some((k) => PI_EXT_RE.test(k))
}

function hasPortableHooks(files: Record<string, string>): boolean {
  const parsed = decodeJson(files['hooks.json'])
  return Boolean(parsed && object(parsed.hooks) && hookJsonHasEntries(parsed))
}

function hasTargetRules(
  files: Record<string, string>,
  fileKeys: string[],
  nonOverlay: string[],
  targetId?: string,
): boolean {
  if (!targetId) {
    return (
      nonOverlay.some((k) => k.startsWith('rules/')) ||
      MANIFEST_PATHS.some((p) => Boolean(decodeJson(files[p])?.rules))
    )
  }
  if (targetId === 'cursor') {
    return (
      nonOverlay.some((k) => /^rules\/.+\.mdc$/iu.test(k)) ||
      fileKeys.some((k) => /^\.cursor\/rules\/.+\.mdc$/iu.test(k)) ||
      Boolean(decodeJson(files['.cursor-plugin/plugin.json'])?.rules)
    )
  }
  if (targetId === 'antigravity') {
    return (
      nonOverlay.some((k) => /^rules\/.+\.md$/iu.test(k)) ||
      fileKeys.some((k) => /^\.antigravity\/rules\/.+\.md$/iu.test(k)) ||
      Boolean(decodeJson(files['.antigravity-plugin/plugin.json'])?.rules)
    )
  }
  // Codex, Claude Code, and Pi do not load plugin rules/ natively; degraded pluginBlocks are checked separately.
  if (targetId === 'codex' || targetId === 'claude' || targetId === 'pi') {
    return false
  }
  return (
    nonOverlay.some((k) => k.startsWith('rules/')) ||
    Boolean(decodeJson(files[manifestPathForTarget(targetId)])?.rules)
  )
}

export function extractPluginCapabilities(
  resource: Resource,
  targetId?: string,
): {
  capabilities: PluginCapability[]
  hookPaths: string[]
} {
  const files = resource.files ?? {}
  const fileKeys = Object.keys(files)
  const nonOverlay = fileKeys.filter((k) => !OVERLAY_PREFIX_RE.test(k))
  const caps = new Set<PluginCapability>()
  const hasManifestKey = (field: string) =>
    targetId
      ? Boolean(decodeJson(files[manifestPathForTarget(targetId)])?.[field])
      : MANIFEST_PATHS.some((p) => Boolean(decodeJson(files[p])?.[field]))

  if (
    resource.components?.some((c) => c.kind === 'skill') ||
    nonOverlay.some((k) => /(?:^|\/)SKILL\.md$/iu.test(k))
  ) {
    caps.add('skills')
  }
  if (
    resource.components?.some((c) => c.kind === 'mcp') ||
    nonOverlay.some((k) =>
      ['mcp.json', '.mcp.json', 'mcp_config.json'].includes(k),
    )
  ) {
    caps.add('mcp')
  }

  const { hasInlineHooks, hookPaths } = collectDeclaredHookPaths(
    files,
    nonOverlay,
    targetId,
  )
  if (hasInlineHooks || hookPaths.length > 0) caps.add('hooks')
  if (hasTargetRules(files, fileKeys, nonOverlay, targetId)) {
    caps.add('rules')
  }
  if (
    targetId !== 'pi' &&
    (nonOverlay.some(
      (k) =>
        k.startsWith('agents/') ||
        ((!targetId || targetId === 'codex') && k.startsWith('codex-agents/')),
    ) ||
      hasManifestKey('agents'))
  ) {
    caps.add('agents')
  }
  if (
    (!targetId || targetId === 'claude' || targetId === 'cursor') &&
    (nonOverlay.some((k) => /^commands\/.+\.md$/iu.test(k)) ||
      hasManifestKey('commands'))
  ) {
    caps.add('commands')
  }
  if ((!targetId || targetId === 'pi') && hasPiExtension(files, fileKeys)) {
    caps.add('pi-extension')
  }

  return { capabilities: sortCapabilities(caps), hookPaths }
}

export function projectCentralPluginForTarget(
  resource: Resource,
  targetId: string,
): { capabilities: PluginCapability[]; hookPaths: string[] } {
  const files = resource.files ?? {}
  const fileKeys = Object.keys(files)
  const nonOverlay = fileKeys.filter((k) => !OVERLAY_PREFIX_RE.test(k))
  const base = extractPluginCapabilities(resource)
  const caps = new Set<PluginCapability>()
  const hookPaths = new Set<string>()
  const prefix = `.${targetId}/`
  const overlay: Record<string, string> = {}
  for (const [k, v] of Object.entries(files)) {
    if (k.startsWith(prefix)) overlay[k.slice(prefix.length)] = v
  }
  const overlayKeys = Object.keys(overlay)

  if (base.capabilities.includes('skills')) caps.add('skills')
  if (base.capabilities.includes('mcp')) caps.add('mcp')
  if (targetId === 'pi') {
    if (base.capabilities.includes('pi-extension')) caps.add('pi-extension')
    return { capabilities: sortCapabilities(caps), hookPaths: [] }
  }

  const overlayHooks = collectDeclaredHookPaths(overlay, overlayKeys, targetId)
  const targetHooks = collectDeclaredHookPaths(files, nonOverlay, targetId)
  const formatMatches =
    resource.format === targetId ||
    Object.hasOwn(files, `.${targetId}-plugin/plugin.json`)

  if (hasPortableHooks(files)) {
    caps.add('hooks')
    hookPaths.add('hooks.json')
  }
  if (overlayHooks.hasInlineHooks || overlayHooks.hookPaths.length > 0) {
    caps.add('hooks')
    for (const p of overlayHooks.hookPaths) hookPaths.add(`.${targetId}/${p}`)
  }
  if (
    formatMatches &&
    (targetHooks.hasInlineHooks || targetHooks.hookPaths.length > 0)
  ) {
    caps.add('hooks')
    for (const p of targetHooks.hookPaths) hookPaths.add(p)
  }
  if (
    ((targetId === 'cursor' || targetId === 'antigravity') &&
      base.capabilities.includes('rules')) ||
    overlayKeys.some((k) => k.startsWith('rules/'))
  ) {
    caps.add('rules')
  }
  if (base.capabilities.includes('agents')) caps.add('agents')
  if (
    (targetId === 'claude' || targetId === 'cursor') &&
    base.capabilities.includes('commands')
  ) {
    caps.add('commands')
  }

  return {
    capabilities: sortCapabilities(caps),
    hookPaths: [...hookPaths].sort(),
  }
}
