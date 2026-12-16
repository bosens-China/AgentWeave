import {
  COMPOSITION_LOCK_FILE,
  type CompositionLockEntry,
  type CompositionUpdateItem,
  type CompositionUpdateResult,
} from '@agentweave/protocol'
import { spawn } from 'node:child_process'
import { basename, join, resolve } from 'node:path'
import { loadLocalOverrides } from '../config.js'
import { readPluginSource } from '../source/source.js'
import type { PluginSource, ResolvedSourceConfig } from '../types.js'
import {
  computeSnapshotIntegrity,
  readCachedSnapshot,
  readCompositionLock,
  writeCachedSnapshot,
  writeCompositionLock,
} from './cache-lock.js'
import { applyImportFilter, type PreparedUpstreamSource } from './merge.js'
import { fetchRemoteImport } from './remote.js'
import { buildSourceSnapshotTree } from './snapshot.js'
import {
  assertSourceCompatibility,
  matchLocalOverride,
  type ResolvedPluginImport,
} from './spec.js'

export type LocalProjectLoader = (localDir: string) => Promise<{
  repoRoot: string
  sources: PluginSource[]
  config: ResolvedSourceConfig
}>

export function runPrepareHook(
  command: string,
  cwd: string,
  originLabel: string,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const chunks: Buffer[] = []
    const collect = (chunk: Buffer) => {
      if (chunks.length < 32) chunks.push(chunk)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', (error) => {
      rejectPromise(
        new Error(
          `执行「${originLabel}」的 prepare 命令失败（${command}）：${error.message}`,
        ),
      )
    })
    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise()
        return
      }
      const output = Buffer.concat(chunks).toString('utf8').trim()
      const detail = output ? `：${output.split('\n').slice(-3).join(' ')}` : ''
      rejectPromise(
        new Error(
          `执行「${originLabel}」的 prepare 命令退出码非零（${String(code)}）${detail}`,
        ),
      )
    })
  })
}

function matchesUpdateTarget(
  spec: ResolvedPluginImport,
  target: string,
): boolean {
  const clean = target.trim()
  if (!clean) return false
  return (
    clean === spec.rawSource ||
    clean === spec.label ||
    clean === spec.lockKey ||
    clean === spec.as ||
    (spec.github !== undefined &&
      (clean === `${spec.github.owner}/${spec.github.repo}` ||
        clean === spec.github.repo))
  )
}

function selectLocalSource(
  sources: PluginSource[],
  spec: ResolvedPluginImport,
  localDir: string,
): PluginSource {
  if (spec.plugin) {
    const found = sources.find((s) => s.meta.name === spec.plugin)
    if (!found) {
      throw new Error(
        `本地插件目录「${localDir}」中未找到名为「${spec.plugin}」的子插件（可用：${sources.map((s) => s.meta.name).join('、')}）`,
      )
    }
    return found
  }
  if (sources.length === 1) return sources[0]
  const folderName = basename(localDir)
  const byFolder = sources.find((s) => s.meta.name === folderName)
  if (byFolder) return byFolder
  throw new Error(
    `本地插件目录「${localDir}」包含多个插件（${sources.map((s) => s.meta.name).join('、')}），请在 imports 中通过 plugin 字段指定目标插件`,
  )
}

export async function resolveUpstreamImports(options: {
  repoRoot: string
  imports: ResolvedPluginImport[]
  privateDirMap?: Record<string, string>
  overrides?: Record<string, string>
  update?: boolean | string[]
  cacheDir?: string
  fetchImpl?: typeof fetch
  coreVersion?: string
  loadLocalProject: LocalProjectLoader
}): Promise<{
  upstreams: PreparedUpstreamSource[]
  lockPath: string
  updatedLock: boolean
  items: CompositionUpdateItem[]
}> {
  const repoRoot = resolve(options.repoRoot)
  const fileOverrides = await loadLocalOverrides(repoRoot)
  const mergedOverrides: Record<string, string> = {
    ...fileOverrides,
    ...(options.overrides ?? {}),
  }

  if (Array.isArray(options.update) && options.update.length) {
    for (const target of options.update) {
      if (!options.imports.some((spec) => matchesUpdateTarget(spec, target))) {
        throw new Error(
          `未在配置文件的 imports 中找到匹配的导入源：「${target}」`,
        )
      }
    }
  }

  const previousLock = await readCompositionLock(repoRoot)
  const nextLockEntries: Record<string, CompositionLockEntry> = {}
  const upstreams: PreparedUpstreamSource[] = []
  const items: CompositionUpdateItem[] = []

  for (const spec of options.imports) {
    const overrideRel = matchLocalOverride(spec, mergedOverrides)
    const effectiveLocal =
      overrideRel ?? (spec.kind === 'local' ? spec.localPath : undefined)

    if (effectiveLocal) {
      const absLocal = resolve(repoRoot, effectiveLocal)
      const localLoaded = await options.loadLocalProject(absLocal)
      const chosen = selectLocalSource(localLoaded.sources, spec, absLocal)
      const snapshotTree = await buildSourceSnapshotTree(
        chosen,
        localLoaded.repoRoot,
      )
      const materialized = readPluginSource(snapshotTree, {
        fallbackId: chosen.meta.name,
        privateDirMap: options.privateDirMap,
      })

      assertSourceCompatibility(materialized.meta, {
        originLabel: `${spec.label} (${absLocal})`,
        versionRange: spec.versionRange,
        coreVersion: options.coreVersion,
      })

      // Keep previous remote lock entry untouched when temporarily overridden locally.
      if (spec.kind === 'remote' && previousLock?.imports[spec.lockKey]) {
        nextLockEntries[spec.lockKey] = previousLock.imports[spec.lockKey]
      }

      const filtered = applyImportFilter(materialized, {
        include: spec.include,
        exclude: spec.exclude,
        originLabel: spec.label,
      })
      upstreams.push({
        originLabel: spec.label,
        namespace: spec.as ?? materialized.meta.name,
        source: filtered,
      })
      items.push({
        key: spec.lockKey,
        source: spec.rawSource,
        requested: spec.requestedKey,
        status: 'local',
        channel: 'local',
        version: materialized.meta.version,
      })
      continue
    }

    const prevEntry = previousLock?.imports[spec.lockKey]
    const explicitRefresh =
      options.update === true ||
      (Array.isArray(options.update) &&
        options.update.some((t) => matchesUpdateTarget(spec, t)))
    const lockMatches =
      Boolean(prevEntry) && prevEntry!.requested === spec.requestedKey

    let resolvedSource: PluginSource
    let nextEntry: CompositionLockEntry

    if (!explicitRefresh && lockMatches && prevEntry) {
      const cached = await readCachedSnapshot(
        prevEntry.integrity,
        options.cacheDir,
      )
      if (cached) {
        resolvedSource = readPluginSource(cached, {
          fallbackId: spec.plugin ?? spec.github?.repo ?? 'plugin',
          privateDirMap: options.privateDirMap,
        })
        nextEntry = prevEntry
      } else {
        const refetched = await fetchRemoteImport(spec, {
          locked: prevEntry,
          privateDirMap: options.privateDirMap,
          fetchImpl: options.fetchImpl,
        })
        const actualIntegrity = computeSnapshotIntegrity(refetched.tree)
        if (actualIntegrity !== prevEntry.integrity) {
          throw new Error(
            `上游源「${spec.label}」远端内容摘要（${actualIntegrity}）与锁文件 ${COMPOSITION_LOCK_FILE}（${prevEntry.integrity}）不一致，若上游覆盖了版本资产请运行 agentweave-core update`,
          )
        }
        await writeCachedSnapshot(refetched.tree, options.cacheDir)
        resolvedSource = refetched.source
        nextEntry = prevEntry
      }
    } else {
      const fetched = await fetchRemoteImport(spec, {
        privateDirMap: options.privateDirMap,
        fetchImpl: options.fetchImpl,
      })
      const integrity = await writeCachedSnapshot(
        fetched.tree,
        options.cacheDir,
      )
      resolvedSource = fetched.source
      nextEntry = {
        source: spec.rawSource,
        requested: spec.requestedKey,
        channel: fetched.channel,
        ...(fetched.version && { version: fetched.version }),
        ...(fetched.resolvedRef && { resolvedRef: fetched.resolvedRef }),
        ...(fetched.commit && { commit: fetched.commit }),
        ...(fetched.archiveUrl && { archiveUrl: fetched.archiveUrl }),
        integrity,
      }
    }

    assertSourceCompatibility(resolvedSource.meta, {
      originLabel: spec.label,
      versionRange: spec.versionRange,
      fallbackTagVersion: nextEntry.version,
      coreVersion: options.coreVersion,
    })

    nextLockEntries[spec.lockKey] = nextEntry
    const status: CompositionUpdateItem['status'] = !prevEntry
      ? 'added'
      : prevEntry.integrity !== nextEntry.integrity ||
          prevEntry.commit !== nextEntry.commit ||
          prevEntry.version !== nextEntry.version
        ? 'updated'
        : 'unchanged'

    items.push({
      key: spec.lockKey,
      source: spec.rawSource,
      requested: spec.requestedKey,
      status,
      channel: nextEntry.channel,
      ...(prevEntry?.version && { previousVersion: prevEntry.version }),
      ...(nextEntry.version && { version: nextEntry.version }),
      ...(prevEntry?.commit && { previousCommit: prevEntry.commit }),
      ...(nextEntry.commit && { commit: nextEntry.commit }),
      integrity: nextEntry.integrity,
    })

    upstreams.push({
      originLabel: spec.label,
      namespace: spec.as ?? resolvedSource.meta.name,
      source: applyImportFilter(resolvedSource, {
        include: spec.include,
        exclude: spec.exclude,
        originLabel: spec.label,
      }),
    })
  }

  const prevJson = previousLock ? JSON.stringify(previousLock.imports) : ''
  const lockPath =
    Object.keys(nextLockEntries).length > 0 || previousLock !== null
      ? await writeCompositionLock(repoRoot, nextLockEntries)
      : join(repoRoot, COMPOSITION_LOCK_FILE)
  const nextJson =
    Object.keys(nextLockEntries).length > 0
      ? JSON.stringify(
          Object.fromEntries(
            Object.keys(nextLockEntries)
              .sort()
              .map((k) => [k, nextLockEntries[k]]),
          ),
        )
      : ''

  return {
    upstreams,
    lockPath,
    updatedLock: prevJson !== nextJson,
    items,
  }
}

export function buildUpdateResult(input: {
  lockPath: string
  updatedLock: boolean
  items: CompositionUpdateItem[]
}): CompositionUpdateResult {
  return {
    lockPath: input.lockPath,
    updated:
      input.updatedLock ||
      input.items.some((i) => i.status === 'added' || i.status === 'updated'),
    items: input.items,
  }
}
