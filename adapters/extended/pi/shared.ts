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

export function discoverRemotePiPackages({
  files,
  modes,
  helpers,
}: {
  files: Record<string, string>
  modes: Record<string, number>
  helpers: {
    toText: (base64: string) => string
    subtree: <T>(
      record: Record<string, T> | undefined,
      directory: string,
    ) => Record<string, T>
  }
}): unknown {
  const pkgPaths = Object.keys(files)
    .filter((p) => p === 'package.json' || p.endsWith('/package.json'))
    .sort(
      (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
    )
  const found: Array<Record<string, unknown>> = []
  for (const pkgPath of pkgPaths) {
    const sourcePath =
      pkgPath === 'package.json'
        ? ''
        : pkgPath.slice(0, -'/package.json'.length)
    if (
      found.some(
        (existing) =>
          existing.sourcePath === '' ||
          sourcePath.startsWith(`${String(existing.sourcePath)}/`),
      )
    ) {
      continue
    }
    let pkg: Record<string, unknown>
    try {
      pkg = JSON.parse(helpers.toText(files[pkgPath])) as Record<
        string,
        unknown
      >
    } catch {
      continue
    }
    if (
      !pkg ||
      typeof pkg !== 'object' ||
      !pkg.pi ||
      typeof pkg.pi !== 'object'
    ) {
      continue
    }
    const piSection = pkg.pi as Record<string, unknown>
    const scopedFiles = sourcePath ? helpers.subtree(files, sourcePath) : files
    const scopedModes = sourcePath ? helpers.subtree(modes, sourcePath) : modes
    const id = String(pkg.name || sourcePath.split('/').pop() || 'pi-package')
      .replace(/^@[^/]+\//, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
    const skillDirs = Array.isArray(piSection.skills)
      ? (piSection.skills as unknown[])
      : ['./skills']
    const components: SkillResource[] = []
    const normalizedFiles: Record<string, string> = {
      'plugin.json': encodeJson({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: id,
        version: typeof pkg.version === 'string' ? pkg.version : '1.0.0',
        description: typeof pkg.description === 'string' ? pkg.description : id,
      }),
    }
    const normalizedModes: Record<string, number> = {}
    for (const rawDir of skillDirs) {
      if (typeof rawDir !== 'string') continue
      const dir = rawDir.replace(/^\.\//, '').replace(/\/$/, '')
      const prefix = dir ? `${dir}/` : ''
      for (const path of Object.keys(scopedFiles)) {
        if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md')) continue
        const skillFolder = path.slice(0, -'/SKILL.md'.length)
        const skillId = skillFolder.split('/').pop()
        if (!skillId) continue
        const subFiles = helpers.subtree(scopedFiles, skillFolder)
        const subModes = helpers.subtree(scopedModes, skillFolder)
        components.push({
          kind: 'skill',
          id: skillId,
          name: skillNameFromMarkdown(
            helpers.toText(subFiles['SKILL.md']),
            skillId,
          ),
          files: subFiles,
          ...(Object.keys(subModes).length && { modes: subModes }),
        })
        for (const [rel, data] of Object.entries(subFiles)) {
          normalizedFiles[`skills/${skillId}/${rel}`] = data
        }
        for (const [rel, mode] of Object.entries(subModes)) {
          normalizedModes[`skills/${skillId}/${rel}`] = mode
        }
      }
    }
    if (!components.length) continue
    found.push({
      kind: 'plugin',
      id,
      name: id,
      format: 'portable',
      files: normalizedFiles,
      ...(Object.keys(normalizedModes).length && {
        modes: normalizedModes,
      }),
      components,
      sourcePath,
    })
  }
  if (!found.length) return null
  return found.length === 1 ? found[0] : found
}

export function completePiPackage(
  files: Record<string, string>,
  modes: Record<string, number>,
  meta: { name: string; version?: string; description?: string },
  overlay?: TreePayload,
) {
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
    const baseManifest: Record<string, unknown> = {
      name: meta.name,
      version: meta.version ?? '1.0.0',
      ...(meta.description && {
        description: meta.description,
      }),
      keywords: ['pi-package'],
      pi: piResources,
    }
    if (overlayManifest) {
      try {
        const parsed = decodeJson(overlayManifest)
        files[MANIFEST_FILE] = isRecord(parsed)
          ? encodeJson(mergeJsonObjects(baseManifest, parsed))
          : overlayManifest
      } catch {
        files[MANIFEST_FILE] = overlayManifest
      }
    } else {
      files[MANIFEST_FILE] = encodeJson(baseManifest)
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
  for (const item of resource.components ?? []) {
    if (item.kind !== 'skill') continue
    const skill = item as SkillResource
    if (!skill.files?.['SKILL.md']) continue
    const prefix = `skills/${skill.id}/`
    for (const [rel, bytes] of Object.entries(skill.files)) {
      files[`${prefix}${rel}`] = bytes
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      modes[`${prefix}${rel}`] = mode
    }
    skillComponents.push(skill)
  }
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
  if (hasOverlay && resource.files?.['plugin.json'] && readSource) {
    const { assets } = readSource({
      files: resource.files,
      modes: resource.modes,
    })
    for (const [path, bytes] of Object.entries(assets?.files ?? {})) {
      files[path] = bytes
      if (assets?.modes?.[path]) modes[path] = assets.modes[path]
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
