import { resolvePlatformAdapter } from '@agentweave/adapters'
import type { SkillShadowConflict } from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import {
  lstat,
  readdir,
  readFile,
  readlink,
  realpath,
  stat,
} from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { resolveBuiltinTargetRoot, resolveSafeHomePath } from './detect.js'

type BuiltSkillInfo = {
  id: string
  skillName: string
  contentHash: string
  skillMdBytes: Buffer
  singleFileOnly: boolean
  builtSkillPath: string
}

type LooseSkillDirConfig = {
  dirs: string[]
  flatSkills: boolean
}

function normalizeSkillKey(value: string): string {
  return value.normalize('NFC').trim().toLowerCase()
}

function extractSkillName(markdown: string, fallback: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(
    markdown.replace(/^\uFEFF/u, ''),
  )
  if (!match) return fallback
  const nameLine =
    /^\s*["']?name["']?\s*:\s*["']?([^"'\n#]+?)["']?\s*(?:#.*)?$/mu.exec(
      match[1],
    )
  return nameLine?.[1]?.trim() || fallback
}

async function safeRealpath(targetPath: string): Promise<string | null> {
  try {
    return await realpath(targetPath)
  } catch {
    return null
  }
}

async function hashSkillDirectory(rootDir: string): Promise<{
  hash: string
  fileCount: number
} | null> {
  const canonicalRoot = await safeRealpath(rootDir)
  if (!canonicalRoot) return null
  const files = new Map<string, Buffer>()
  const visitedDirs = new Set<string>([canonicalRoot])

  async function walk(currentDir: string): Promise<boolean> {
    const entries = await readdir(currentDir, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.DS_Store' || entry.name === '__pycache__') continue
      const fullPath = join(currentDir, entry.name)
      const info = await stat(fullPath).catch(() => null)
      if (!info) return false
      if (info.isDirectory()) {
        const realDir = await safeRealpath(fullPath)
        if (!realDir || visitedDirs.has(realDir)) continue
        visitedDirs.add(realDir)
        if (!(await walk(fullPath))) return false
      } else if (info.isFile()) {
        const rel = relative(canonicalRoot!, fullPath).split(sep).join('/')
        files.set(rel, await readFile(fullPath))
      }
    }
    return true
  }

  const ok = await walk(canonicalRoot)
  if (!ok) return null
  const digest = createHash('sha256')
  for (const rel of [...files.keys()].sort()) {
    digest.update(rel)
    digest.update('\0')
    digest.update(files.get(rel)!)
    digest.update('\0')
  }
  return { hash: digest.digest('hex'), fileCount: files.size }
}

async function readBuiltSkills(builtDir: string): Promise<BuiltSkillInfo[]> {
  const skillsRoot = join(builtDir, 'skills')
  let entries
  try {
    entries = await readdir(skillsRoot, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw error
  }

  const skills: BuiltSkillInfo[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const skillDir = join(skillsRoot, entry.name)
    const dirInfo = await lstat(skillDir).catch(() => null)
    if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) continue
    const skillMdPath = join(skillDir, 'SKILL.md')
    const mdInfo = await lstat(skillMdPath).catch(() => null)
    if (!mdInfo || mdInfo.isSymbolicLink() || !mdInfo.isFile()) continue
    const skillMdBytes = await readFile(skillMdPath)
    const hashed = await hashSkillDirectory(skillDir)
    if (!hashed) continue
    skills.push({
      id: entry.name,
      skillName: extractSkillName(skillMdBytes.toString('utf8'), entry.name),
      contentHash: hashed.hash,
      skillMdBytes,
      singleFileOnly: hashed.fileCount === 1,
      builtSkillPath: skillDir,
    })
  }
  return skills
}

async function resolveLooseSkillDirs(options: {
  targetId: string
  home: string
  pluginName: string
  planRoot?: string
}): Promise<LooseSkillDirConfig> {
  const { targetId, home, pluginName, planRoot } = options
  const absHome = resolve(home)
  const sharedDir = join(absHome, '.agents/skills')
  const candidates: string[] = []
  let flatSkills = false

  if (targetId === 'codex') {
    const root = await resolveBuiltinTargetRoot('codex', absHome)
    candidates.push(sharedDir, join(root, 'skills'))
  } else if (targetId === 'claude') {
    const root = await resolveBuiltinTargetRoot('claude', absHome)
    candidates.push(join(root, 'skills'))
  } else if (targetId === 'cursor') {
    const root = await resolveBuiltinTargetRoot('cursor', absHome)
    candidates.push(sharedDir, join(root, 'skills'))
  } else if (targetId === 'antigravity') {
    const root = await resolveBuiltinTargetRoot('antigravity', absHome)
    candidates.push(join(root, 'skills'))
  } else if (targetId === 'pi') {
    const root = await resolveBuiltinTargetRoot('pi', absHome)
    candidates.push(sharedDir, join(root, 'skills'))
    flatSkills = true
  } else {
    const adapter = resolvePlatformAdapter(targetId)
    if (adapter?.resolvePaths) {
      const resolved = await adapter.resolvePaths(absHome)
      if (resolved.usesSharedSkills) candidates.push(sharedDir)
      if (resolved.skills) candidates.push(resolved.skills)
      if (resolved.privateSkills) candidates.push(resolved.privateSkills)
      flatSkills = resolved.flatSkills === true
    } else {
      candidates.push(sharedDir)
      if (planRoot) {
        try {
          const resolvedRoot = await resolveSafeHomePath(
            absHome,
            planRoot,
            pluginName,
            'skill-conflicts.root',
          )
          candidates.push(join(resolvedRoot, 'skills'))
        } catch {
          // Ignore invalid plan root hints when checking loose skills.
        }
      }
    }
  }

  return {
    dirs: [...new Set(candidates.map((dir) => resolve(dir)))],
    flatSkills,
  }
}

async function buildExcludedSkillPaths(options: {
  skillId: string
  builtSkillPath: string
  pluginName: string
  installedPaths: string[]
}): Promise<{ resolvedSet: Set<string>; realSet: Set<string> }> {
  const resolvedSet = new Set<string>()
  const realSet = new Set<string>()
  const addCandidate = async (candidate: string) => {
    resolvedSet.add(resolve(candidate))
    const real = await safeRealpath(candidate)
    if (real) realSet.add(real)
  }

  await addCandidate(options.builtSkillPath)
  for (const installedPath of options.installedPaths) {
    await addCandidate(installedPath)
    await addCandidate(join(installedPath, 'skills', options.skillId))
    await addCandidate(
      join(
        installedPath,
        'plugins',
        options.pluginName,
        'skills',
        options.skillId,
      ),
    )
  }

  return { resolvedSet, realSet }
}

export function formatSkillShadowConflict(
  conflict: SkillShadowConflict,
): string {
  const skillLabel =
    conflict.skillName && conflict.skillName !== conflict.skillId
      ? `${conflict.skillName} (${conflict.skillId})`
      : conflict.skillId
  const details: string[] = []
  if (conflict.isSymlink) {
    details.push(
      conflict.symlinkTarget ? `软链接 → ${conflict.symlinkTarget}` : '软链接',
    )
  }
  details.push(conflict.sameContent ? '内容一致' : '内容不同，可能遮蔽插件版本')
  return `Skill「${skillLabel}」与本机散装目录同名（${conflict.shadowedByPath}，${details.join('，')}）；已默认保留未删除，如需消除重复请手动清理或使用 AgentWeave 管理端清理。`
}

export async function detectSkillShadowConflicts(options: {
  builtDir: string
  targetId: string
  targetName: string
  pluginName: string
  home: string
  installedPaths: string[]
  planRoot?: string
}): Promise<{ conflicts: SkillShadowConflict[]; warnings: string[] }> {
  const builtSkills = await readBuiltSkills(options.builtDir)
  if (!builtSkills.length) return { conflicts: [], warnings: [] }

  const { dirs, flatSkills } = await resolveLooseSkillDirs({
    targetId: options.targetId,
    home: options.home,
    pluginName: options.pluginName,
    planRoot: options.planRoot,
  })

  const excludedBySkillId = new Map<
    string,
    { resolvedSet: Set<string>; realSet: Set<string> }
  >()
  for (const skill of builtSkills) {
    excludedBySkillId.set(
      skill.id,
      await buildExcludedSkillPaths({
        skillId: skill.id,
        builtSkillPath: skill.builtSkillPath,
        pluginName: options.pluginName,
        installedPaths: options.installedPaths,
      }),
    )
  }

  const conflicts: SkillShadowConflict[] = []
  const seenKeys = new Set<string>()

  for (const looseDir of dirs) {
    let entries
    try {
      entries = await readdir(looseDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const candidatePath = join(looseDir, entry.name)
      const linkInfo = await lstat(candidatePath).catch(() => null)
      if (!linkInfo) continue
      const isSymlink = linkInfo.isSymbolicLink()
      const symlinkTarget = isSymlink
        ? await readlink(candidatePath).catch(() => undefined)
        : undefined
      const resolvedReal = await safeRealpath(candidatePath)
      const targetInfo = resolvedReal
        ? await stat(resolvedReal).catch(() => null)
        : null

      let looseEntryKind: 'dir' | 'flat-md' | 'broken-symlink' | null = null
      let looseName: string | null = null
      let looseDirHash: string | null | undefined
      let looseFlatBytes: Buffer | null = null

      if (!resolvedReal && isSymlink) {
        looseEntryKind = 'broken-symlink'
        looseName =
          flatSkills && entry.name.endsWith('.md')
            ? entry.name.slice(0, -3)
            : entry.name
      } else if (targetInfo?.isDirectory()) {
        const skillMdPath = join(resolvedReal!, 'SKILL.md')
        const mdInfo = await stat(skillMdPath).catch(() => null)
        if (!mdInfo?.isFile()) continue
        const mdText = await readFile(skillMdPath, 'utf8').catch(() => null)
        if (mdText === null) continue
        looseEntryKind = 'dir'
        looseName = extractSkillName(mdText, entry.name)
      } else if (
        flatSkills &&
        targetInfo?.isFile() &&
        entry.name.endsWith('.md')
      ) {
        looseFlatBytes = await readFile(resolvedReal!).catch(() => null)
        if (!looseFlatBytes) continue
        looseEntryKind = 'flat-md'
        looseName = extractSkillName(
          looseFlatBytes.toString('utf8'),
          entry.name.slice(0, -3),
        )
      }

      if (!looseEntryKind || !looseName) continue
      const entryKey = normalizeSkillKey(
        looseEntryKind === 'flat-md' ? entry.name.slice(0, -3) : entry.name,
      )
      const looseNameKey = normalizeSkillKey(looseName)

      for (const skill of builtSkills) {
        const skillIdKey = normalizeSkillKey(skill.id)
        const skillNameKey = normalizeSkillKey(skill.skillName)
        const matches =
          entryKey === skillIdKey ||
          looseNameKey === skillIdKey ||
          looseNameKey === skillNameKey
        if (!matches) continue

        const excluded = excludedBySkillId.get(skill.id)!
        if (
          excluded.resolvedSet.has(resolve(candidatePath)) ||
          (resolvedReal && excluded.realSet.has(resolvedReal))
        ) {
          continue
        }

        const dedupeKey = `${skill.id}\0${resolvedReal ?? resolve(candidatePath)}`
        if (seenKeys.has(dedupeKey)) continue
        seenKeys.add(dedupeKey)

        let sameContent = false
        if (looseEntryKind === 'dir' && resolvedReal) {
          if (looseDirHash === undefined) {
            looseDirHash =
              (await hashSkillDirectory(resolvedReal))?.hash ?? null
          }
          sameContent = looseDirHash === skill.contentHash
        } else if (looseEntryKind === 'flat-md' && looseFlatBytes) {
          sameContent =
            skill.singleFileOnly && looseFlatBytes.equals(skill.skillMdBytes)
        }

        conflicts.push({
          skillId: skill.id,
          skillName: skill.skillName,
          pluginName: options.pluginName,
          targetId: options.targetId,
          targetName: options.targetName,
          shadowedByPath: candidatePath,
          sameContent,
          isSymlink,
          ...(symlinkTarget !== undefined && { symlinkTarget }),
        })
      }
    }
  }

  return {
    conflicts,
    warnings: conflicts.map(formatSkillShadowConflict),
  }
}
