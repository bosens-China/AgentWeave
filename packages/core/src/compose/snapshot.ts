import {
  BUILD_MANIFEST_FILE,
  SOURCE_SNAPSHOT_DIR,
  SUPPORTED_BUILD_MANIFEST_VERSIONS,
  type BuildManifest,
} from '@agentweave/protocol'
import { parseTarGzBuffer } from '@agentweave/protocol/node'
import { applyCopyRules, applyExcludeRules } from '../build/build-files.js'
import { FIXED_SOURCE_PATHS, platformFolderFor } from '../config.js'
import {
  extractPluginSource,
  readPluginSource,
  serializePluginSource,
  subtree,
} from '../source/source.js'
import type { CoreTree, PluginSource } from '../types.js'

const PREFERRED_EXTRACT_TARGETS = ['cursor', 'antigravity', 'claude', 'codex']

export async function buildSourceSnapshotTree(
  source: PluginSource,
  repoRoot: string,
): Promise<CoreTree> {
  const tree = serializePluginSource(source)

  if (source.config.copy.length) {
    const universal = source.config.copy.filter((rule) => !rule.targets?.length)
    if (universal.length) {
      await applyCopyRules(repoRoot, '*', universal, tree)
    }
    const scoped = source.config.copy.filter((rule) => rule.targets?.length)
    for (const rule of scoped) {
      for (const targetId of rule.targets ?? []) {
        const subTree: CoreTree = { files: {} }
        await applyCopyRules(repoRoot, targetId, [rule], subTree)
        const folder = platformFolderFor(targetId)
        for (const [rel, data] of Object.entries(subTree.files)) {
          tree.files[`${folder}/${rel}`] = data
        }
        for (const [rel, mode] of Object.entries(subTree.modes ?? {})) {
          tree.modes = tree.modes ?? {}
          tree.modes[`${folder}/${rel}`] = mode
        }
      }
    }
  }

  const universalExcludes = source.config.exclude.filter(
    (rule) => !rule.targets?.length,
  )
  if (universalExcludes.length) {
    applyExcludeRules(
      '*',
      universalExcludes,
      tree,
      new Set([FIXED_SOURCE_PATHS.manifest]),
    )
  }

  return tree
}

export async function extractSourcesFromArchiveBuffer(
  gzBuffer: Buffer,
  options?: {
    privateDirMap?: Record<string, string>
    label?: string
  },
): Promise<PluginSource[]> {
  const { entries } = await parseTarGzBuffer(gzBuffer, {
    label: options?.label ?? 'Release 归档',
  })

  const snapshotPrefix = `${SOURCE_SNAPSHOT_DIR}/`
  const snapshotNames = new Set<string>()
  for (const entry of entries) {
    if (entry.type !== 'file' || !entry.path.startsWith(snapshotPrefix))
      continue
    const rest = entry.path.slice(snapshotPrefix.length)
    const parts = rest.split('/')
    if (parts.length === 2 && parts[1] === FIXED_SOURCE_PATHS.manifest) {
      snapshotNames.add(parts[0])
    }
  }

  const collectEntries = (prefix?: string) => {
    const files: Record<string, string> = {}
    const modes: Record<string, number> = {}
    for (const entry of entries) {
      if (entry.type !== 'file') continue
      if (prefix && !entry.path.startsWith(prefix)) continue
      files[entry.path] = entry.content.toString('base64')
      if ((entry.mode & 0o111) !== 0) {
        modes[entry.path] = entry.mode & 0o777
      }
    }
    return { files, modes }
  }

  if (snapshotNames.size > 0) {
    const { files, modes } = collectEntries(snapshotPrefix)
    return [...snapshotNames].sort().map((name) => {
      const dir = `${SOURCE_SNAPSHOT_DIR}/${name}`
      const subFiles = subtree(files, dir)
      const subModes = subtree(modes, dir)
      return readPluginSource(
        {
          files: subFiles,
          ...(Object.keys(subModes).length && { modes: subModes }),
        },
        { fallbackId: name, privateDirMap: options?.privateDirMap },
      )
    })
  }

  const manifestEntry = entries.find(
    (entry): entry is Extract<(typeof entries)[number], { type: 'file' }> =>
      entry.type === 'file' && entry.path === BUILD_MANIFEST_FILE,
  )
  if (!manifestEntry) {
    throw new Error(
      `${options?.label ?? 'Release 归档'}缺少 ${BUILD_MANIFEST_FILE} 清单文件`,
    )
  }
  const manifest = JSON.parse(
    manifestEntry.content.toString('utf8'),
  ) as BuildManifest
  if (
    typeof manifest.version !== 'number' ||
    !(SUPPORTED_BUILD_MANIFEST_VERSIONS as readonly number[]).includes(
      manifest.version,
    )
  ) {
    throw new Error(
      `${options?.label ?? 'Release 归档'}使用了不支持的构建清单版本（version=${String(manifest.version)}，当前仅支持 v${SUPPORTED_BUILD_MANIFEST_VERSIONS.join(' / v')}），请升级 @agentweave/core 后重试`,
    )
  }
  const byPlugin = new Map<
    string,
    Array<{ targetId: string; dir: string; files: number }>
  >()
  for (const target of manifest.targets ?? []) {
    if (!target.dir || target.files === 0) continue
    const pluginName = target.pluginName ?? manifest.pluginName
    const list = byPlugin.get(pluginName) ?? []
    list.push({
      targetId: target.targetId,
      dir: target.dir,
      files: target.files,
    })
    byPlugin.set(pluginName, list)
  }
  if (!byPlugin.size) {
    throw new Error(
      `${options?.label ?? 'Release 归档'}不包含可提取的目标插件目录`,
    )
  }

  const extracted: PluginSource[] = []
  for (const [pluginName, targets] of byPlugin.entries()) {
    const chosen =
      PREFERRED_EXTRACT_TARGETS.map((id) =>
        targets.find((t) => t.targetId === id),
      ).find(Boolean) ?? targets[0]
    const dirPrefix = chosen.dir.endsWith('/') ? chosen.dir : `${chosen.dir}/`
    const { files, modes } = collectEntries(dirPrefix)
    const subFiles = subtree(files, chosen.dir)
    const subModes = subtree(modes, chosen.dir)
    const src = extractPluginSource(
      {
        files: subFiles,
        ...(Object.keys(subModes).length && { modes: subModes }),
      },
      chosen.targetId,
      undefined,
      { privateDirMap: options?.privateDirMap },
    )
    if (!src.meta.name) src.meta.name = pluginName
    extracted.push(src)
  }
  return extracted
}
