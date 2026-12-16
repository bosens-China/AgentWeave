import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDirectory, readDirectoryTree } from '../build/build-files.js'
import { decodeBase64, splitFrontmatter } from '../source/source-common.js'
import type { CoreTree, PluginSource, SourceConfigInput } from '../types.js'
import {
  buildSkillsOnlyPluginSource,
  FALLBACK_SKIP_SEGMENTS,
  isSkillMdFilename,
  locateSkillsFromPaths,
  parseSkillsShContainers,
  SAFE_SKILL_ID_PATTERN,
  SKILLS_SH_CONFIG_FILE,
  type LocatedSkillDir,
} from './skills-discovery.js'

export async function readLocalSkillsOnlyRepo(
  repoRoot: string,
  options: {
    fallbackId: string
    config?: SourceConfigInput
  },
): Promise<PluginSource | null> {
  const absRoot = resolve(repoRoot)
  if (!(await isDirectory(absRoot))) return null

  const allPaths: string[] = []
  async function walkPaths(current: string, relPrefix: string, depth: number) {
    if (depth > 6) return
    const entries = await readdir(current, { withFileTypes: true }).catch(
      () => [],
    )
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (FALLBACK_SKIP_SEGMENTS.has(entry.name)) continue
        await walkPaths(join(current, entry.name), rel, depth + 1)
      } else if (entry.isFile()) {
        if (
          isSkillMdFilename(entry.name) ||
          rel === SKILLS_SH_CONFIG_FILE ||
          rel === 'package.json'
        ) {
          allPaths.push(rel)
        }
      }
    }
  }
  await walkPaths(absRoot, '', 0)

  let extraContainers: string[] = []
  if (allPaths.includes(SKILLS_SH_CONFIG_FILE)) {
    const rawSh = await readFile(
      join(absRoot, SKILLS_SH_CONFIG_FILE),
      'utf8',
    ).catch(() => '')
    if (rawSh) extraContainers = parseSkillsShContainers(rawSh)
  }

  const located = locateSkillsFromPaths(allPaths, {
    fallbackId: options.fallbackId,
    extraContainers,
  })
  if (!located.length) return null

  const combinedFiles: Record<string, string> = {}
  const combinedModes: Record<string, number> = {}
  if (allPaths.includes('package.json')) {
    const rawPkg = await readFile(join(absRoot, 'package.json')).catch(
      () => null,
    )
    if (rawPkg) combinedFiles['package.json'] = rawPkg.toString('base64')
  }

  for (const item of located) {
    const targetAbs = item.dir ? join(absRoot, item.dir) : absRoot
    const subTree = await readDirectoryTree(targetAbs, new Set())
    const prefix = item.dir ? `${item.dir}/` : ''
    for (const [rel, data] of Object.entries(subTree.files)) {
      combinedFiles[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(subTree.modes ?? {})) {
      combinedModes[`${prefix}${rel}`] = mode
    }
  }

  return buildSkillsOnlyPluginSource(
    {
      files: combinedFiles,
      ...(Object.keys(combinedModes).length && { modes: combinedModes }),
    },
    located,
    options,
  )
}

export async function extractGitSkillsOnlySource<
  TEntry extends { path: string },
>(options: {
  remoteUrl: string
  fallbackId: string
  entries: TEntry[]
  includeSkills?: string[]
  readBlobs: (selected: TEntry[]) => Promise<CoreTree>
}): Promise<PluginSource> {
  const allPaths = options.entries.map((e) => e.path)
  let extraContainers: string[] = []

  const shEntry = options.entries.find((e) => e.path === SKILLS_SH_CONFIG_FILE)
  if (shEntry) {
    const shTree = await options.readBlobs([shEntry])
    if (shTree.files[SKILLS_SH_CONFIG_FILE]) {
      extraContainers = parseSkillsShContainers(
        decodeBase64(shTree.files[SKILLS_SH_CONFIG_FILE]),
      )
    }
  }

  const located = locateSkillsFromPaths(allPaths, {
    fallbackId: options.fallbackId,
    extraContainers,
  })
  if (!located.length) {
    throw new Error(
      `远程仓库「${options.remoteUrl}」既未包含标准 agentweave/ 插件清单，也未找到任何 SKILL.md 技能目录`,
    )
  }

  let selectedDirs: LocatedSkillDir[] = located
  if (options.includeSkills?.length) {
    const targetNames = new Set(options.includeSkills)
    const matchedNames = new Set<string>()
    const matchedDirs: LocatedSkillDir[] = []
    const folderCandidates: LocatedSkillDir[] = []
    const remaining: LocatedSkillDir[] = []
    const discoveredIds: string[] = []
    for (const item of located) {
      if (targetNames.has(item.folderId)) {
        folderCandidates.push(item)
      } else {
        remaining.push(item)
      }
    }

    const inspectCandidates = async (batch: LocatedSkillDir[]) => {
      if (!batch.length) return
      const mdEntries = batch
        .map((item) => options.entries.find((e) => e.path === item.skillMdPath))
        .filter((e): e is TEntry => Boolean(e))
      const mdTree = await options.readBlobs(mdEntries)
      for (const item of batch) {
        const b64 = mdTree.files[item.skillMdPath]
        if (!b64) continue
        const { frontmatter } = splitFrontmatter(decodeBase64(b64))
        const fmName = frontmatter.name?.trim()
        const resolvedId =
          fmName && SAFE_SKILL_ID_PATTERN.test(fmName) ? fmName : item.folderId
        discoveredIds.push(resolvedId)
        if (targetNames.has(resolvedId) && !matchedNames.has(resolvedId)) {
          matchedDirs.push(item)
          matchedNames.add(resolvedId)
        }
      }
    }

    await inspectCandidates(folderCandidates)
    if (matchedNames.size < targetNames.size && remaining.length > 0) {
      await inspectCandidates(remaining)
    }
    if (matchedNames.size < targetNames.size) {
      const missing = [...targetNames].filter((n) => !matchedNames.has(n))
      const available = (
        discoveredIds.length ? discoveredIds : located.map((l) => l.folderId)
      ).slice(0, 8)
      throw new Error(
        `远程仓库「${options.remoteUrl}」中未找到 include 指定的 Skill：${missing.join('、')}（可用：${available.join('、')}）`,
      )
    }
    selectedDirs = matchedDirs
  }

  const wantedEntries = options.entries.filter((entry) => {
    if (entry.path === 'package.json') return true
    return selectedDirs.some((item) =>
      item.dir ? entry.path.startsWith(`${item.dir}/`) : true,
    )
  })
  const fullTree = await options.readBlobs(wantedEntries)
  return buildSkillsOnlyPluginSource(fullTree, selectedDirs, {
    fallbackId: options.fallbackId,
    includeSkillsFilter: options.includeSkills,
  })
}
