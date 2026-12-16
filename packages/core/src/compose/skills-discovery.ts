import { posix } from 'node:path'
import semver from 'semver'
import { resolveSourceConfig } from '../config.js'
import {
  decodeBase64,
  splitFrontmatter,
  subtree,
} from '../source/source-common.js'
import type {
  CoreTree,
  PluginSkillEntry,
  PluginSource,
  SourceConfigInput,
} from '../types.js'

export const SKILLS_SH_CONFIG_FILE = 'skills.sh.json'

export const PRIORITY_SKILL_CONTAINERS = [
  'skills',
  'skills/.curated',
  'skills/.experimental',
  'skills/.system',
  '.agents/skills',
  '.claude/skills',
  '.cursor/skills',
  '.codex/skills',
  '.gemini/skills',
  '.gemini/config/skills',
  'agent/skills',
  '.github/skills',
  '.opencode/skills',
  '.windsurf/skills',
  '.roo/skills',
  '.cline/skills',
] as const

export const CONTAINER_SKIP_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
])
export const FALLBACK_SKIP_SEGMENTS = new Set([
  ...CONTAINER_SKIP_SEGMENTS,
  'dist',
  'build',
  '.next',
  '.venv',
  'venv',
])

const ROOT_SKILL_EXCLUDED_FILES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'skills-lock.json',
  'skills.sh.json',
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.npmrc',
])

export const SAFE_SKILL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u

export type LocatedSkillDir = {
  dir: string
  folderId: string
  skillMdPath: string
}

export function isSkillMdFilename(filename: string): boolean {
  return filename === 'SKILL.md' || filename.toLowerCase() === 'skill.md'
}

export function parseSkillsShContainers(rawJsonText: string): string[] {
  try {
    const parsed = JSON.parse(rawJsonText) as unknown
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !Array.isArray((parsed as Record<string, unknown>).paths)
    ) {
      return []
    }
    const out: string[] = []
    for (const item of (parsed as { paths: unknown[] }).paths) {
      if (
        typeof item !== 'string' ||
        !item.startsWith('./') ||
        item.includes('\\')
      ) {
        continue
      }
      const cleaned = posix.normalize(item.slice(2)).replace(/\/+$/u, '')
      if (
        !cleaned ||
        cleaned === '.' ||
        cleaned === '..' ||
        cleaned.startsWith('../') ||
        cleaned.startsWith('/')
      ) {
        continue
      }
      if (!out.includes(cleaned)) out.push(cleaned)
    }
    return out
  } catch {
    return []
  }
}

export function locateSkillsFromPaths(
  allPaths: string[],
  options: {
    fallbackId: string
    extraContainers?: string[]
  },
): LocatedSkillDir[] {
  const skillMdByDir = new Map<string, string>()
  for (const filePath of [...allPaths].sort()) {
    const base = posix.basename(filePath)
    if (!isSkillMdFilename(base)) continue
    const dir = posix.dirname(filePath)
    const normalizedDir = dir === '.' ? '' : dir
    const prev = skillMdByDir.get(normalizedDir)
    if (!prev || base === 'SKILL.md') {
      skillMdByDir.set(normalizedDir, filePath)
    }
  }
  if (!skillMdByDir.size) return []

  const rootSkillMd = skillMdByDir.get('')
  if (rootSkillMd) {
    return [{ dir: '', folderId: options.fallbackId, skillMdPath: rootSkillMd }]
  }

  const hasAncestorSkillDir = (dir: string, stopPrefix: string): boolean => {
    let current = posix.dirname(dir)
    while (current && current !== '.' && current !== stopPrefix) {
      if (
        (!stopPrefix || current.startsWith(`${stopPrefix}/`)) &&
        skillMdByDir.has(current)
      ) {
        return true
      }
      const parent = posix.dirname(current)
      if (parent === current) break
      current = parent
    }
    return false
  }

  const extraContainers = options.extraContainers ?? []
  const containers = [
    ...extraContainers,
    ...PRIORITY_SKILL_CONTAINERS.filter((c) => !extraContainers.includes(c)),
  ]

  const results: LocatedSkillDir[] = []
  const seenDirs = new Set<string>()
  const seenFolderIds = new Set<string>()

  for (const container of containers) {
    const prefix = `${container}/`
    const candidates = [...skillMdByDir.entries()]
      .filter(([dir]) => dir.startsWith(prefix))
      .sort(
        ([a], [b]) =>
          a.split('/').length - b.split('/').length || a.localeCompare(b),
      )

    for (const [dir, skillMdPath] of candidates) {
      if (seenDirs.has(dir)) continue
      const relSegments = dir.slice(prefix.length).split('/')
      if (
        relSegments.length < 1 ||
        relSegments.length > 3 ||
        relSegments.some((seg) => CONTAINER_SKIP_SEGMENTS.has(seg))
      ) {
        continue
      }
      if (hasAncestorSkillDir(dir, container)) continue
      const folderId = posix.basename(dir)
      if (
        !SAFE_SKILL_ID_PATTERN.test(folderId) ||
        seenFolderIds.has(folderId)
      ) {
        continue
      }
      seenDirs.add(dir)
      seenFolderIds.add(folderId)
      results.push({ dir, folderId, skillMdPath })
    }
  }

  if (results.length > 0) return results

  const fallbackCandidates = [...skillMdByDir.entries()].sort(
    ([a], [b]) =>
      a.split('/').length - b.split('/').length || a.localeCompare(b),
  )
  for (const [dir, skillMdPath] of fallbackCandidates) {
    if (!dir) continue
    const segments = dir.split('/')
    if (
      segments.length > 5 ||
      segments.some((seg) => FALLBACK_SKIP_SEGMENTS.has(seg))
    ) {
      continue
    }
    if (hasAncestorSkillDir(dir, '')) continue
    const folderId = posix.basename(dir)
    if (!SAFE_SKILL_ID_PATTERN.test(folderId) || seenFolderIds.has(folderId)) {
      continue
    }
    seenDirs.add(dir)
    seenFolderIds.add(folderId)
    results.push({ dir, folderId, skillMdPath })
  }

  return results
}

function extractUsablePackageVersion(
  files: Record<string, string>,
): string | undefined {
  const rawPkg = files['package.json']
  if (!rawPkg) return undefined
  try {
    const parsed = JSON.parse(decodeBase64(rawPkg)) as Record<string, unknown>
    if (typeof parsed.version !== 'string') return undefined
    const clean = semver.valid(parsed.version.trim())
    if (!clean || clean === '0.0.0') return undefined
    return clean
  } catch {
    return undefined
  }
}

export function buildSkillsOnlyPluginSource(
  tree: CoreTree,
  located: LocatedSkillDir[],
  options: {
    fallbackId: string
    config?: SourceConfigInput
    includeSkillsFilter?: string[]
  },
): PluginSource {
  const config = resolveSourceConfig(options.config)
  const filterSet = options.includeSkillsFilter?.length
    ? new Set(options.includeSkillsFilter)
    : null
  const skills: PluginSkillEntry[] = []
  const usedIds = new Set<string>()

  for (const item of located) {
    const rawFiles = item.dir
      ? subtree(tree.files, item.dir)
      : Object.fromEntries(
          Object.entries(tree.files).filter(
            ([p]) =>
              !ROOT_SKILL_EXCLUDED_FILES.has(p) &&
              !p.startsWith('tsconfig') &&
              !p.split('/').some((seg) => FALLBACK_SKIP_SEGMENTS.has(seg)),
          ),
        )
    const rawModes = item.dir
      ? subtree(tree.modes, item.dir)
      : { ...(tree.modes ?? {}) }
    for (const p of Object.keys(rawModes)) {
      if (!Object.hasOwn(rawFiles, p)) delete rawModes[p]
    }

    const relSkillMd = item.dir
      ? item.skillMdPath.slice(item.dir.length + 1)
      : item.skillMdPath
    const mdB64 = rawFiles[relSkillMd]
    if (!mdB64) continue

    if (relSkillMd !== 'SKILL.md') {
      rawFiles['SKILL.md'] = mdB64
      delete rawFiles[relSkillMd]
      if (rawModes[relSkillMd]) {
        rawModes['SKILL.md'] = rawModes[relSkillMd]
        delete rawModes[relSkillMd]
      }
    }

    const { frontmatter } = splitFrontmatter(decodeBase64(mdB64))
    const fmName = frontmatter.name?.trim()
    const resolvedId =
      fmName && SAFE_SKILL_ID_PATTERN.test(fmName) ? fmName : item.folderId

    if (filterSet && !filterSet.has(resolvedId)) {
      continue
    }
    if (usedIds.has(resolvedId)) continue
    usedIds.add(resolvedId)

    skills.push({
      id: resolvedId,
      files: rawFiles,
      ...(Object.keys(rawModes).length && { modes: rawModes }),
    })
  }

  const version = extractUsablePackageVersion(tree.files)
  return {
    config,
    meta: {
      id: options.fallbackId,
      name: options.fallbackId,
      ...(version && { version }),
    },
    skills,
    mcps: [],
    agents: [],
    rules: [],
    platforms: {},
  }
}
