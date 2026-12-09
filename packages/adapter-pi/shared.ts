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

export function buildPiPackageTree(resource: PluginResource) {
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
  if (!skillComponents.length) return null
  files[MANIFEST_FILE] = encodeJson({
    name: `agentweave-${resource.id.toLowerCase()}`,
    version: '1.0.0',
    keywords: ['pi-package'],
    pi: { skills: ['./skills'] },
  })
  return { tree: { files, modes }, skillComponents }
}
