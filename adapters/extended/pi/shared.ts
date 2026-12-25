import { buildPiFileFilter, PI_MANIFEST_PATH_KEYS } from './package-files.js'

export const PACKAGE_FOLDER = 'agentweave-packages'
export const OWNERSHIP_FILE = '.agentweave-package.json'
export const MANIFEST_FILE = 'package.json'

export type TreePayload = {
  files?: Record<string, string>
  modes?: Record<string, number>
}

export type SkillResource = {
  kind: 'skill'
  id: string
  name: string
  files?: Record<string, string>
  modes?: Record<string, number>
}

export type PluginResource = {
  kind: 'plugin'
  id: string
  name: string
  files?: Record<string, string>
  modes?: Record<string, number>
  components?: Array<SkillResource | { kind: string; id: string; name: string }>
}

export type PiEntry = {
  path: string
  expected: string | null
  managed: boolean
  index: number
  provided: SkillResource[]
  resource: PluginResource
}

export type PiSnapshotState = {
  settings: Record<string, unknown>
  settingsPath: string
  expected: string | null
  packages: unknown[]
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function mergeJsonObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    const existing = result[key]
    if (isRecord(existing) && isRecord(value)) {
      result[key] = mergeJsonObjects(existing, value)
    } else {
      result[key] = value
    }
  }
  return result
}

export function detectPiResourceDirs(
  files: Record<string, string>,
): Record<string, string[]> {
  const pi: Record<string, string[]> = {}
  const keys = Object.keys(files)
  if (keys.some((p) => p.startsWith('skills/') && p.endsWith('/SKILL.md'))) {
    pi.skills = ['./skills']
  }
  if (keys.some((p) => p.startsWith('extensions/'))) {
    pi.extensions = ['./extensions']
  }
  if (keys.some((p) => p.startsWith('prompts/'))) {
    pi.prompts = ['./prompts']
  }
  if (keys.some((p) => p.startsWith('themes/'))) {
    pi.themes = ['./themes']
  }
  return pi
}

export function encodeJson(value: unknown): string {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8').toString(
    'base64',
  )
}

export function decodeJson(base64: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(base64, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/u, ''),
  ) as Record<string, unknown>
}

export function sourceOf(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (
    entry &&
    typeof entry === 'object' &&
    'source' in entry &&
    typeof (entry as { source?: unknown }).source === 'string'
  ) {
    return (entry as { source: string }).source
  }
  return undefined
}

export function skillNameFromMarkdown(text: string, fallback: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  if (!match) return fallback
  const nameLine =
    /^\s*["']?name["']?\s*:\s*["']?([^"'\n#]+?)["']?\s*(?:#.*)?$/mu.exec(
      match[1],
    )
  return nameLine?.[1]?.trim() || fallback
}

export function extractSkillComponents(payload: TreePayload): SkillResource[] {
  const groups = new Map<
    string,
    { files: Record<string, string>; modes: Record<string, number> }
  >()
  for (const [filePath, data] of Object.entries(payload.files ?? {})) {
    const match = /^skills\/([^/]+)\/(.+)$/u.exec(filePath)
    if (!match) continue
    const [, id, rel] = match
    const bucket = groups.get(id) ?? { files: {}, modes: {} }
    bucket.files[rel] = data
    if (payload.modes?.[filePath]) bucket.modes[rel] = payload.modes[filePath]
    groups.set(id, bucket)
  }
  const skills: SkillResource[] = []
  for (const [id, bucket] of [...groups.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!Object.hasOwn(bucket.files, 'SKILL.md')) continue
    const text = Buffer.from(bucket.files['SKILL.md'], 'base64').toString(
      'utf8',
    )
    skills.push({
      kind: 'skill',
      id,
      name: skillNameFromMarkdown(text, id),
      files: bucket.files,
      ...(Object.keys(bucket.modes).length ? { modes: bucket.modes } : {}),
    })
  }
  return skills
}

export function stripOwnership(payload: TreePayload) {
  const files = { ...(payload.files ?? {}) }
  const modes = { ...(payload.modes ?? {}) }
  delete files[OWNERSHIP_FILE]
  delete modes[OWNERSHIP_FILE]
  return { files, modes }
}

export { discoverRemotePiPackages } from './discover.js'

const NON_PI_PLUGIN_MANIFESTS = [
  'plugin.json',
  '.codex-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  '.antigravity-plugin/plugin.json',
]

function hasNativePiField(rawBase64: string | undefined): boolean {
  if (!rawBase64) return false
  try {
    const parsed = decodeJson(rawBase64)
    if (!isRecord(parsed.pi)) return false
    return PI_MANIFEST_PATH_KEYS.some(
      (key) =>
        Array.isArray((parsed.pi as Record<string, unknown>)[key]) &&
        ((parsed.pi as Record<string, unknown>)[key] as unknown[]).length > 0,
    )
  } catch {
    return false
  }
}

function mergeManifestLayer(
  base: Record<string, unknown>,
  rawBase64: string,
): Record<string, unknown> | null {
  try {
    const parsed = decodeJson(rawBase64)
    return isRecord(parsed) ? mergeJsonObjects(base, parsed) : null
  } catch {
    return null
  }
}

export function completePiPackage(
  files: Record<string, string>,
  modes: Record<string, number>,
  meta: { name: string; version?: string; description?: string },
  overlay?: TreePayload,
) {
  const existingManifest = files[MANIFEST_FILE]
  const overlayManifest = overlay?.files?.[MANIFEST_FILE]
  if (overlay) {
    for (const [rel, data] of Object.entries(overlay.files ?? {})) {
      if (rel === MANIFEST_FILE) continue
      files[rel] = data
    }
    for (const [rel, mode] of Object.entries(overlay.modes ?? {})) {
      modes[rel] = mode
    }
  }
  const piResources = detectPiResourceDirs(files)
  const hasNativePayload =
    Object.keys(piResources).length > 0 || Boolean(overlayManifest)
  if (hasNativePayload) {
    let manifestObj: Record<string, unknown> = {
      name: meta.name,
      version: meta.version ?? '1.0.0',
      ...(meta.description && {
        description: meta.description,
      }),
      keywords: ['pi-package'],
      pi: piResources,
    }
    if (existingManifest) {
      const merged = mergeManifestLayer(manifestObj, existingManifest)
      if (merged) manifestObj = merged
    }
    if (overlayManifest) {
      const merged = mergeManifestLayer(manifestObj, overlayManifest)
      files[MANIFEST_FILE] = merged ? encodeJson(merged) : overlayManifest
    } else {
      files[MANIFEST_FILE] = encodeJson(manifestObj)
    }
  }
  return hasNativePayload
}

export type ReadPiSource = (tree: {
  files: Record<string, string>
  modes?: Record<string, number>
}) => { assets?: TreePayload }

export function buildPiPackageTree(
  resource: PluginResource,
  readSource?: ReadPiSource,
) {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const skillComponents: SkillResource[] = []
  const overlay = {
    files: {} as Record<string, string>,
    modes: {} as Record<string, number>,
  }
  for (const [path, bytes] of Object.entries(resource.files ?? {})) {
    if (!path.startsWith('.pi/')) continue
    const rel = path.slice(4)
    overlay.files[rel] = bytes
    if (resource.modes?.[path]) overlay.modes[rel] = resource.modes[path]
  }
  const hasOverlay = Object.keys(overlay.files).length > 0
  const hasNonPiManifest = NON_PI_PLUGIN_MANIFESTS.some((p) =>
    Object.hasOwn(resource.files ?? {}, p),
  )
  const isImportedPiPackage =
    !hasOverlay &&
    Object.hasOwn(resource.files ?? {}, MANIFEST_FILE) &&
    (!hasNonPiManifest || hasNativePiField(resource.files?.[MANIFEST_FILE]))
  const piFileFilter = isImportedPiPackage
    ? buildPiFileFilter(
        resource.files?.[MANIFEST_FILE],
        MANIFEST_FILE,
        decodeJson,
      )
    : null
  for (const item of resource.components ?? []) {
    if (item.kind !== 'skill') continue
    const skill = item as SkillResource
    if (!skill.files?.['SKILL.md']) continue
    const prefix = `skills/${skill.id}/`
    if (piFileFilter && !piFileFilter(`${prefix}SKILL.md`)) continue
    const filteredFiles: Record<string, string> = {}
    const filteredModes: Record<string, number> = {}
    for (const [rel, bytes] of Object.entries(skill.files)) {
      const fullPath = `${prefix}${rel}`
      if (piFileFilter && !piFileFilter(fullPath)) continue
      files[fullPath] = bytes
      filteredFiles[rel] = bytes
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      const fullPath = `${prefix}${rel}`
      if (piFileFilter && !piFileFilter(fullPath)) continue
      modes[fullPath] = mode
      filteredModes[rel] = mode
    }
    const { modes: _origModes, ...skillRest } = skill
    skillComponents.push({
      ...skillRest,
      files: filteredFiles,
      ...(Object.keys(filteredModes).length ? { modes: filteredModes } : {}),
    })
  }
  if (isImportedPiPackage) {
    const cleaned = stripOwnership(resource)
    for (const [path, bytes] of Object.entries(cleaned.files)) {
      if (piFileFilter && !piFileFilter(path)) continue
      if (!Object.hasOwn(files, path)) files[path] = bytes
    }
    for (const [path, mode] of Object.entries(cleaned.modes)) {
      if (piFileFilter && !piFileFilter(path)) continue
      if (!Object.hasOwn(modes, path)) modes[path] = mode
    }
    const resolvedSkills =
      skillComponents.length > 0
        ? skillComponents
        : extractSkillComponents({ files, modes })
    return { tree: { files, modes }, skillComponents: resolvedSkills }
  }
  if (resource.files?.['plugin.json'] && readSource) {
    const { assets } = readSource({
      files: resource.files,
      modes: resource.modes,
    })
    for (const [path, bytes] of Object.entries(assets?.files ?? {})) {
      if (!Object.hasOwn(files, path)) files[path] = bytes
      if (assets?.modes?.[path] && !Object.hasOwn(modes, path)) {
        modes[path] = assets.modes[path]
      }
    }
  } else {
    for (const [path, bytes] of Object.entries(resource.files ?? {})) {
      if (!path.startsWith('scripts/') && path !== MANIFEST_FILE) continue
      if (!Object.hasOwn(files, path)) files[path] = bytes
      if (resource.modes?.[path] && !Object.hasOwn(modes, path)) {
        modes[path] = resource.modes[path]
      }
    }
  }
  const manifest =
    hasOverlay && resource.files?.['plugin.json']
      ? decodeJson(resource.files['plugin.json'])
      : {}
  const meta = {
    // 没有扩展时沿用旧包名和版本，避免已有安装被无端替换。
    name: hasOverlay ? resource.id : `agentweave-${resource.id.toLowerCase()}`,
    ...(typeof manifest.version === 'string' && { version: manifest.version }),
    ...(typeof manifest.description === 'string' && {
      description: manifest.description,
    }),
  }
  if (!completePiPackage(files, modes, meta, overlay)) return null
  return { tree: { files, modes }, skillComponents }
}
