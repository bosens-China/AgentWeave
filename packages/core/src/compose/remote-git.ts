import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { AGENTWEAVE_SOURCE_DIR, FIXED_SOURCE_PATHS } from '../config.js'
import { readPluginSource, subtree } from '../source/source.js'
import type { CoreTree, PluginSource } from '../types.js'
import {
  listRemoteGitRefs,
  MAX_GIT_OUTPUT_BYTES,
  runGitCommand,
  type RemoteGitRefs,
} from './remote-git-exec.js'
import { extractGitSkillsOnlySource } from './skills-discovery-io.js'

export { listRemoteGitRefs, runGitCommand, type RemoteGitRefs }

const MAX_IMPORT_FILES = 6_000

type TreeBlobEntry = {
  path: string
  mode: string
  oid: string
}

function isSafeRelativePath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\0')) {
    return false
  }
  const segments = relPath.split('/')
  return !segments.some((seg) => !seg || seg === '.' || seg === '..')
}

function parseLsTreeEntries(rawTree: Buffer, subDir?: string): TreeBlobEntry[] {
  const prefix = subDir ? `${subDir}/` : ''
  const entries: TreeBlobEntry[] = []

  for (const record of rawTree.toString('utf8').split('\0')) {
    const tabIdx = record.indexOf('\t')
    if (tabIdx === -1) continue
    const fullPath = record.slice(tabIdx + 1)
    if (prefix && !fullPath.startsWith(prefix)) continue
    const relPath = fullPath.slice(prefix.length)
    const [mode, kind, oid] = record.slice(0, tabIdx).split(/\s+/u)
    if (
      kind !== 'blob' ||
      (mode !== '100644' && mode !== '100755') ||
      !oid ||
      !isSafeRelativePath(relPath)
    ) {
      continue
    }
    entries.push({ path: relPath, mode, oid })
  }
  return entries
}

async function readBlobsToTree(
  cwd: string,
  entries: TreeBlobEntry[],
): Promise<CoreTree> {
  if (!entries.length) return { files: {} }
  if (entries.length > MAX_IMPORT_FILES) {
    throw new Error('远程 Git 插件目录超出 128 MiB 或 6000 个文件上限')
  }
  const uniqueOids = [...new Set(entries.map((e) => e.oid))]
  await runGitCommand(
    [
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-recurse-submodules',
      '--no-auto-gc',
      '--stdin',
      'origin',
    ],
    { cwd, input: `${uniqueOids.join('\n')}\n` },
  ).catch(() => {})

  const batch = await runGitCommand(['cat-file', '--batch'], {
    cwd,
    input: entries.map((e) => `${e.oid}\n`).join(''),
  })
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  let cursor = 0
  let totalBytes = 0

  for (const entry of entries) {
    const newline = batch.indexOf(10, cursor)
    if (newline === -1) {
      throw new Error(`远程 Git 返回了不完整的文件对象：${entry.path}`)
    }
    const header = batch.toString('utf8', cursor, newline)
    const expectedPrefix = `${entry.oid} blob `
    if (!header.startsWith(expectedPrefix)) {
      throw new Error(`远程 Git 返回了不完整的文件对象：${entry.path}`)
    }
    const size = Number.parseInt(header.slice(expectedPrefix.length), 10)
    if (
      !Number.isFinite(size) ||
      size < 0 ||
      batch[newline + size + 1] !== 10
    ) {
      throw new Error(`远程 Git 返回了不完整的文件对象：${entry.path}`)
    }
    totalBytes += size
    if (totalBytes > MAX_GIT_OUTPUT_BYTES) {
      throw new Error('远程 Git 插件目录超出 128 MiB 或 6000 个文件上限')
    }
    files[entry.path] = batch.toString(
      'base64',
      newline + 1,
      newline + size + 1,
    )
    if (entry.mode === '100755') {
      modes[entry.path] = 0o755
    }
    cursor = newline + size + 2
  }
  return Object.keys(modes).length ? { files, modes } : { files }
}

function locateCandidatePluginRoots(paths: string[]): string[] | null {
  const pathSet = new Set(paths)
  if (pathSet.has(`${AGENTWEAVE_SOURCE_DIR}/${FIXED_SOURCE_PATHS.manifest}`)) {
    return [AGENTWEAVE_SOURCE_DIR]
  }
  const subAw = paths
    .filter((p) => {
      const parts = p.split('/')
      return (
        parts.length === 3 &&
        parts[0] === AGENTWEAVE_SOURCE_DIR &&
        parts[2] === FIXED_SOURCE_PATHS.manifest
      )
    })
    .map((p) => posix.dirname(p))
  if (subAw.length) return subAw.sort()

  const pkgAw = paths
    .filter(
      (p) =>
        p.endsWith(
          `/${AGENTWEAVE_SOURCE_DIR}/${FIXED_SOURCE_PATHS.manifest}`,
        ) && !p.startsWith(`${AGENTWEAVE_SOURCE_DIR}/`),
    )
    .map((p) => posix.dirname(p))
  if (pkgAw.length) return pkgAw.sort()

  if (pathSet.has(FIXED_SOURCE_PATHS.manifest)) return ['']
  if (paths.some((p) => p.startsWith(`${AGENTWEAVE_SOURCE_DIR}/`))) {
    return [AGENTWEAVE_SOURCE_DIR]
  }
  return null
}

export async function fetchGitPluginSource(options: {
  remoteUrl: string
  revision: string
  subDir?: string
  pluginName?: string
  fallbackId: string
  includeSkills?: string[]
  privateDirMap?: Record<string, string>
}): Promise<PluginSource> {
  const workDir = await mkdtemp(join(tmpdir(), 'agentweave-git-import-'))
  try {
    await runGitCommand(['init', '--bare', '--template='], { cwd: workDir })
    await runGitCommand(['remote', 'add', '--', 'origin', options.remoteUrl], {
      cwd: workDir,
    })
    await runGitCommand(
      [
        'fetch',
        '--depth=1',
        '--filter=blob:none',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-auto-gc',
        '--',
        'origin',
        options.revision,
      ],
      { cwd: workDir },
    )
    const lsTree = await runGitCommand(
      [
        '--literal-pathspecs',
        'ls-tree',
        '--full-tree',
        '-rz',
        'FETCH_HEAD',
        '--',
        ...(options.subDir ? [options.subDir] : []),
      ],
      { cwd: workDir, limit: 16 * 1024 * 1024 },
    )

    const entries = parseLsTreeEntries(lsTree, options.subDir)
    if (!entries.length) {
      throw new Error(
        `远程仓库「${options.remoteUrl}」${options.subDir ? `子目录「${options.subDir}」` : ''}中未找到任何文件`,
      )
    }

    const roots = locateCandidatePluginRoots(entries.map((e) => e.path))
    if (!roots) {
      return await extractGitSkillsOnlySource({
        remoteUrl: options.remoteUrl,
        fallbackId: options.fallbackId,
        entries,
        includeSkills: options.includeSkills,
        readBlobs: (selected) => readBlobsToTree(workDir, selected),
      })
    }
    let chosenRoot = roots[0]

    if (roots.length > 1) {
      if (!options.pluginName) {
        throw new Error(
          `远程仓库「${options.remoteUrl}」包含多个插件目录（${roots.join('、')}），请在 imports 配置中通过 plugin 字段指定目标插件名称`,
        )
      }
      // Inspect lightweight `plugin.json` manifests first to match `meta.name`.
      const manifestEntries = roots
        .map((r) => {
          const target = r
            ? `${r}/${FIXED_SOURCE_PATHS.manifest}`
            : FIXED_SOURCE_PATHS.manifest
          return entries.find((e) => e.path === target)
        })
        .filter((e): e is TreeBlobEntry => Boolean(e))
      const manifestTree = await readBlobsToTree(workDir, manifestEntries)

      const matched = roots.find((r) => {
        if (posix.basename(r) === options.pluginName) return true
        const mPath = r
          ? `${r}/${FIXED_SOURCE_PATHS.manifest}`
          : FIXED_SOURCE_PATHS.manifest
        const raw = manifestTree.files[mPath]
        if (!raw) return false
        try {
          const doc = JSON.parse(
            Buffer.from(raw, 'base64').toString('utf8'),
          ) as Record<string, unknown>
          return doc.name === options.pluginName
        } catch {
          return false
        }
      })
      if (!matched) {
        throw new Error(
          `远程仓库「${options.remoteUrl}」中未找到名为「${options.pluginName}」的子插件`,
        )
      }
      chosenRoot = matched
    }

    const scopedEntries = chosenRoot
      ? entries.filter((e) => e.path.startsWith(`${chosenRoot}/`))
      : entries
    const fullTree = await readBlobsToTree(workDir, scopedEntries)
    const pluginFiles = chosenRoot
      ? subtree(fullTree.files, chosenRoot)
      : fullTree.files
    const pluginModes = chosenRoot
      ? subtree(fullTree.modes, chosenRoot)
      : fullTree.modes

    const source = readPluginSource(
      {
        files: pluginFiles,
        ...(pluginModes &&
          Object.keys(pluginModes).length && { modes: pluginModes }),
      },
      {
        fallbackId:
          options.pluginName ??
          (chosenRoot && chosenRoot !== AGENTWEAVE_SOURCE_DIR
            ? posix.basename(chosenRoot)
            : options.fallbackId),
        privateDirMap: options.privateDirMap,
      },
    )
    if (options.pluginName && source.meta.name !== options.pluginName) {
      throw new Error(
        `远程仓库「${options.remoteUrl}」中的插件名称为「${source.meta.name}」，与请求的 plugin「${options.pluginName}」不匹配`,
      )
    }
    return source
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}
