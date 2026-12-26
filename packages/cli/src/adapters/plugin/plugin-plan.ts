import type { Resource } from '@agentweave/protocol'
import { join } from 'node:path'
import { errorMessage } from '../../errors.js'
import {
  pluginFromFiles,
  pluginFromFilesWithSpec,
} from '../../central/plugin/plugin.js'
import { semanticTreeFingerprint } from '../canonical-fingerprint.js'
import { checkName, fingerprint, keyOf, pathState } from '../files.js'
import { executable, nativeName } from './plugin-install.js'
import { convertPlugin, packagePayload } from './plugin-convert.js'
import { splitCodexAgentFiles, stripCodexAgentPaths } from './codex-agents.js'
import type { readPlugins } from './plugins.js'
import type {
  NativeTarget,
  PluginEntry,
  PluginOperation,
  SectionPlan,
} from '../types.js'

export { convertPlugin } from './plugin-convert.js'

const managedReason = {
  builtin: '是平台内置插件，本次保留',
  'unverified-bundle': '的随附清单无法核实，本次保留',
  account: '由 Claude 账号同步，请在 Claude Code 中管理',
} as const

export async function planPlugins(
  target: NativeTarget,
  snapshot: Awaited<ReturnType<typeof readPlugins>>,
  desired: Map<string, Resource>,
  selective: boolean,
  warnings: string[],
  deletedPluginIds?: Set<string>,
): Promise<SectionPlan> {
  if (!target.plugin) throw new Error(`${target.name} 不支持完整插件`)
  const { kind, root } = target.plugin
  const native = kind === 'codex' || kind === 'claude'
  const changes: SectionPlan['changes'] = []
  const operations: SectionPlan['operations'] = []
  const pluginOperations: PluginOperation[] = []
  const skipped: Record<string, string> = {}
  const aligned: NonNullable<SectionPlan['aligned']> = []
  const provided: NonNullable<SectionPlan['provided']> = []
  const codexAgents: Record<string, Record<string, string>> = {}
  const notices = snapshot.unreadableProtected.filter(
    (n) => !selective || desired.has(n.name),
  )
  const installed = new Map<string, PluginEntry[]>()
  for (const entry of snapshot.entries) {
    if (entry.managedBy && (!selective || desired.has(entry.resource.id))) {
      notices.push({
        reason: 'protected',
        management: entry.managedBy,
        key: keyOf(entry.resource),
        kind: 'plugin',
        name: entry.resource.name,
        path: entry.path,
      })
    }
    const id = entry.resource.id.toLowerCase()
    installed.set(id, [...(installed.get(id) ?? []), entry])
  }
  const desiredNames = new Set()
  for (const resource of desired.values()) {
    const id = checkName(resource.id).toLowerCase()
    if (desiredNames.has(id))
      throw new Error(`中央仓库中存在大小写冲突的插件：${id}`)
    desiredNames.add(id)
    const entries = installed.get(id) ?? []
    if (entries.length > 1 || snapshot.unavailable.has(id)) {
      const reason = `${target.name} 的插件 ${resource.id} 存在多份安装或无法读取原版本，本次保留`
      warnings.push(reason)
      skipped[keyOf(resource)] = reason
      continue
    }
    try {
      const current = entries[0]
      if (current?.managedBy) {
        const reason = `${resource.name} ${managedReason[current.managedBy]}`
        warnings.push(reason)
        skipped[keyOf(resource)] = reason
        continue
      }
      const rawPayload = convertPlugin(resource, target, warnings)
      const split =
        kind === 'codex'
          ? splitCodexAgentFiles(rawPayload)
          : { pluginPayload: rawPayload, agentFiles: {} }
      const payload = split.pluginPayload
      if (Object.keys(split.agentFiles).length) {
        codexAgents[resource.id] = split.agentFiles
      }
      const currentTree = current
        ? kind === 'codex'
          ? stripCodexAgentPaths(packagePayload(current.resource))
          : packagePayload(current.resource)
        : null
      const beforeFingerprint = fingerprint(currentTree)
      const semanticBefore = currentTree
        ? semanticTreeFingerprint(currentTree)
        : null
      const semanticAfter = semanticTreeFingerprint(payload)
      const delivered =
        target.plugin.kind === 'custom'
          ? pluginFromFilesWithSpec(
              payload.files,
              payload.modes,
              target.plugin.spec,
            )
          : pluginFromFiles(payload.files, payload.modes, target.plugin.kind)
      const components = delivered?.components ?? []
      if (current && semanticBefore === semanticAfter) {
        aligned.push({
          id: resource.id,
          path: current.path,
          local: semanticBefore,
        })
        continue
      }
      const path =
        current?.path ??
        (native ? join(root, 'plugins') : join(root, resource.id))
      if (!native && !current && (await pathState(path)))
        throw new Error(`目标已有无法识别的内容：${path}`)
      const change: SectionPlan['changes'][number] = {
        ...(semanticBefore && { beforeHash: semanticBefore }),
        afterHash: semanticAfter,
        contentHash: fingerprint([
          current?.nativeId,
          current?.enabled,
          beforeFingerprint,
          payload,
        ]),
        action: current ? 'overwrite' : 'add',
        key: keyOf(resource),
        name: resource.name,
        kind: 'plugin',
        path,
      }
      if (native) {
        nativeName(resource.id)
        if (current?.enabled === false)
          warnings.push(`${resource.name} 当前已停用，覆盖安装后会启用`)
        pluginOperations.push({
          id: resource.id,
          payload,
          current,
          beforeFingerprint,
        })
      } else
        operations.push({
          path,
          expected: current?.expected ?? null,
          beforeFingerprint,
          verifyTree: Boolean(current),
          ...payload,
        })
      changes.push(change)
      provided.push(
        ...components.map((component) => ({
          plugin: resource.name,
          resource: component,
        })),
      )
    } catch (error) {
      warnings.push(`${resource.name} → ${target.name}：${errorMessage(error)}`)
      skipped[keyOf(resource)] = errorMessage(error)
    }
  }
  // vNext: never implicitly delete untracked plugins during sync; only delete explicitly requested IDs.
  if (deletedPluginIds?.size)
    for (const [id, entries] of installed) {
      if (desiredNames.has(id)) continue
      if (!deletedPluginIds.has(id)) continue
      for (const current of entries) {
        if (current.managedBy) {
          warnings.push(
            `${current.resource.name} ${managedReason[current.managedBy]}`,
          )
          continue
        }
        const currentTree =
          kind === 'codex'
            ? stripCodexAgentPaths(packagePayload(current.resource))
            : packagePayload(current.resource)
        const beforeFingerprint = fingerprint(currentTree)
        const semanticBefore = semanticTreeFingerprint(currentTree)
        const change: SectionPlan['changes'][number] = {
          beforeHash: semanticBefore,
          contentHash: fingerprint([
            current.nativeId,
            current.enabled,
            beforeFingerprint,
            null,
          ]),
          action: 'delete',
          key: keyOf(current.resource),
          name: current.resource.name,
          kind: 'plugin',
          path: current.path,
        }
        if (native)
          pluginOperations.push({
            id: current.resource.id,
            current,
            beforeFingerprint,
          })
        else
          operations.push({
            path: current.path,
            expected: current.expected,
            beforeFingerprint,
            verifyTree: true,
          })
        changes.push(change)
      }
    }
  if (pluginOperations.length && !(await executable(target))) {
    warnings.push(`缺少 ${target.name} 的命令行程序，当前只可扫描已安装插件`)
    return {
      changes: [],
      operations: [],
      pluginOperations: [],
      notices,
      skipped,
    }
  }
  return {
    changes,
    operations,
    pluginOperations,
    provided,
    ...(Object.keys(codexAgents).length && { codexAgents }),
    aligned,
    notices,
    ...(Object.keys(skipped).length && { skipped }),
  }
}
