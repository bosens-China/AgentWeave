import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Resource } from '@agentweave/protocol'
import {
  assertParents,
  fingerprint,
  keyOf,
  pathState,
  readTree,
  validFilePath,
} from '../adapters/files.js'
import { scanTargets } from '../adapters/index.js'
import type { ScanSource } from '../adapters/index.js'
import { readMcp } from '../adapters/mcp/mcp.js'
import { matchesProjectedMcp } from '../adapters/mcp/mcp-project.js'
import { resolveTargets, targetFor } from '../adapters/targets.js'
import {
  EMPTY_SYNC_POLICY,
  isResourceAllowedForTarget,
  readSyncPolicy,
} from '../central/sync-policy.js'
import {
  compared as compareResources,
  matching,
  sameContent,
} from '../central/resource.js'
import { compareLocalSnapshot } from '../local-snapshot.js'
import {
  inboundCandidates,
  RequestError,
  stringList,
  type Settings,
} from './helpers.js'
import { slimCandidateResource } from './payload-slim.js'

export function createScanHelpers({
  home,
  repositoryRoot,
  listResources,
  readSettings,
  saveSettings,
}: {
  home: string
  repositoryRoot: string
  listResources: () => Promise<Resource[]>
  readSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
}) {
  const scanSources = new Map<string, ScanSource>()

  async function scan(body: Record<string, unknown>, edited?: ScanSource) {
    const targetIds = stringList(body.targetIds, 'Agent', true)
    const result = await scanTargets({ home, repositoryRoot, targetIds })
    const { candidates, warnings, issues, sources, targets } = result
    const [resources, settings, syncPolicy] = await Promise.all([
      listResources(),
      readSettings(),
      repositoryRoot
        ? readSyncPolicy(repositoryRoot)
        : Promise.resolve(EMPTY_SYNC_POLICY),
    ])
    const { bindings = [], localSnapshot } = settings
    const { snapshot, changes, removed } = compareLocalSnapshot(
      localSnapshot,
      result,
    )
    const compared = compareResources(
      inboundCandidates(candidates, resources, bindings, targets),
      resources,
    )
    const components = resources.flatMap((plugin) =>
      (plugin.components ?? []).map((resource) => ({ plugin, resource })),
    )
    const targetById = new Map(targets.map((target) => [target.id, target]))
    compared.candidates.forEach((candidate, index) => {
      const raw = candidates[index].resource
      const readerIds = candidate.readers?.length
        ? candidate.readers
        : [candidate.targetId]
      if (!matching(resources, raw)) {
        const related = components.filter(
          (item) => keyOf(item.resource) === keyOf(raw),
        )
        if (
          related.some(
            (item) =>
              sameContent(item.resource, raw) ||
              matchesProjectedMcp(item.resource, raw, readerIds, (id) =>
                targetById.get(id),
              ),
          )
        )
          candidate.status = 'same'
        else if (related.length) {
          candidate.status = 'conflict'
          candidate.componentConflict = [
            ...new Set([
              ...(candidate.componentConflict ?? []),
              ...related.map((item) => item.plugin.name),
            ]),
          ]
        }
      }
      if (candidate.status === 'new' && candidate.componentConflict?.length)
        candidate.status = 'conflict'
      candidate.resource = raw
      if (localSnapshot || candidate.status !== 'same')
        candidate.localChange = changes.get(candidate.id)
    })
    const availableKeys = new Set([
      ...resources.map(keyOf),
      ...components.map(
        ({ plugin, resource }) => keyOf(plugin) + '/' + keyOf(resource),
      ),
    ])
    const missingBindings = bindings.filter((b) => {
      if (!availableKeys.has(b.key)) return false
      if (
        !isResourceAllowedForTarget(syncPolicy, b.targetId, {
          kind: b.kind,
          id: b.id,
        })
      ) {
        return false
      }
      const pluginMatch = /^plugin:([^/]+)\//u.exec(b.key)
      if (
        pluginMatch &&
        !isResourceAllowedForTarget(syncPolicy, b.targetId, {
          kind: 'plugin',
          id: pluginMatch[1],
        })
      ) {
        return false
      }
      return (
        targets.some((t) => t.id === b.targetId) &&
        !issues.some((i) => i.targetId === b.targetId && i.kind === b.kind) &&
        !candidates.some(
          (c) =>
            (c.readers?.includes(b.targetId) || c.targetId === b.targetId) &&
            c.resource.kind === b.kind &&
            c.resource.id === b.id,
        )
      )
    })
    const missing = missingBindings.map(({ key, targetId, kind, name }) => ({
      key,
      targetId,
      kind,
      name,
    }))
    const localRemovals = removed.map((item) => {
      const binding = bindings.find(
        (b) =>
          b.targetId === item.targetId &&
          b.kind === item.kind &&
          b.id === item.resourceId,
      )
      return binding && availableKeys.has(binding.key)
        ? { ...item, key: binding.key }
        : item
    })
    if (!localSnapshot)
      localRemovals.push(
        ...missingBindings.map(
          ({ id: resourceId, key, targetId, kind, name }) => ({
            resourceId,
            key,
            targetId,
            kind,
            name,
          }),
        ),
      )

    if (
      body.record === true &&
      (!localSnapshot || changes.size || removed.length)
    )
      await saveSettings({ ...settings, localSnapshot: snapshot })

    if (!targetIds) scanSources.clear()
    else {
      for (const [id, source] of scanSources)
        if (targetIds.includes(source.targetId)) scanSources.delete(id)
    }
    const primarySources = new Map<string, ScanSource>()
    for (const source of sources) {
      if (!primarySources.has(source.id)) primarySources.set(source.id, source)
    }
    for (const source of primarySources.values())
      scanSources.set(source.id, source)
    const updated =
      edited &&
      sources.find(
        (source) =>
          source.targetId === edited.targetId &&
          source.path === edited.path &&
          source.mcpId === edited.mcpId,
      )
    return {
      ...compared,
      candidates: compared.candidates.map((candidate) => ({
        ...candidate,
        resource: slimCandidateResource(candidate.resource),
      })),
      missing,
      localChanges: { removed: localRemovals },
      targets: targets.map(({ id, name }) => ({ id, name })),
      warnings,
      issues,
      ...(updated && { updatedId: updated.id }),
    }
  }

  function findScanSource(id: string) {
    const exact = scanSources.get(id)
    if (exact) return exact
    const trimmed = id.trim()
    if (trimmed.length >= 6) {
      const matches = [...scanSources.entries()].filter(([key]) =>
        key.startsWith(trimmed),
      )
      if (matches.length === 1) return matches[0][1]
      if (matches.length > 1) {
        throw new RequestError(
          `标识前缀「${trimmed}」匹配到多个资源，请提供更长前缀。`,
        )
      }
    }
    throw new RequestError('资源已变化，请重新扫描。')
  }

  async function pluginFiles(source: ScanSource) {
    if (!source.plugin) throw new RequestError('该资源不是插件。')
    await assertParents(home, join(source.plugin.root, 'placeholder'))
    const info = await lstat(source.plugin.root)
    if (!info.isDirectory()) throw new RequestError('插件目录无法读取。')
    return (source.plugin.files ??= Object.keys(
      (await readTree(source.plugin.root)).files,
    ))
  }

  async function scanSource(source: ScanSource, filePath?: unknown) {
    let path = source.path
    if (source.plugin) {
      if (
        !validFilePath(filePath) ||
        !(await pluginFiles(source)).includes(filePath)
      )
        throw new RequestError('请选择插件中的有效文件。')
      path = join(source.plugin.root, filePath)
      await assertParents(home, path)
    } else if (filePath !== undefined)
      throw new RequestError('该资源不支持选择文件。')
    const info = await lstat(path)
    if (!info.isFile()) throw new RequestError('只能编辑普通文件。')
    const expected = await pathState(path)
    const bytes = await readFile(path)
    let content = ''
    let binary = bytes.includes(0)
    try {
      if (!binary)
        content = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes)
    } catch {
      binary = true
    }
    let snapshot: Awaited<ReturnType<typeof readMcp>> | undefined
    if (source.mcpId !== undefined) {
      const target = targetFor(
        await resolveTargets({ home, repositoryRoot }),
        source.targetId,
      )
      const location = target.mcp?.path === path ? target.mcp : undefined
      if (!location) throw new RequestError('MCP 配置位置已变化，请重新扫描。')
      snapshot = await readMcp(target, location)
    }
    if (
      snapshot &&
      (snapshot.raw !== content || snapshot.expected !== expected)
    )
      throw new RequestError('文件已被修改，请重新扫描。')
    return {
      ...source,
      path,
      expected,
      mode: info.mode & 0o777,
      content,
      binary,
      snapshot,
      revision: fingerprint([expected, bytes.toString('base64')]),
    }
  }

  return { scan, findScanSource, pluginFiles, scanSource }
}
