import type { Resource } from '@agentweave/protocol'
import { basename, dirname, join } from 'node:path'
import { actualPath, keyOf } from '../../files.js'
import type { NativeTarget } from '../../types.js'
import { matchesSkill } from './sync-private-skills.js'
import { syncHash } from '../ledger/sync-baseline.js'
import type { Entry, openComponentLedger } from '../ledger/component-ledger.js'
import type { SharedSkillsLedger } from '../ledger/shared-skills-ledger.js'

export function createSkillDeletePolicy({
  target,
  targets,
  allow,
  pluginSkills,
  sharedLedger,
  affected,
  cleanShared,
  sharedCleanupPaths,
  warnings,
}: {
  target: NativeTarget
  targets: NativeTarget[]
  allow: (entry: Entry) => boolean
  pluginSkills: { resource: Resource }[] | null
  sharedLedger: SharedSkillsLedger
  affected: Map<string, string[]>
  cleanShared: boolean
  sharedCleanupPaths: string[]
  warnings: string[]
}) {
  const activeTargetIds = new Set(
    targets.filter((t) => t.detected).map((t) => t.id),
  )
  const targetNames = new Map(targets.map((t) => [t.id, t.name]))
  return (entry: Entry) => {
    if (!pluginSkills || !allow(entry)) return false
    const providedByPlugin = pluginSkills.some(({ resource }) =>
      matchesSkill(entry.resource, resource),
    )
    if (target.usesSharedSkills) {
      const { tracked, stillUsedBy } = sharedLedger.release(
        entry.resource.id,
        target.id,
        activeTargetIds,
      )
      if (!tracked && affected.get(entry.path)?.length && !cleanShared) {
        sharedCleanupPaths.push(entry.path)
        warnings.push('保留其他平台正在读取的未登记共享 Skill：' + entry.path)
        return false
      }
      if (stillUsedBy.length && !cleanShared) {
        sharedCleanupPaths.push(entry.path)
        const otherNames = stillUsedBy
          .map((id) => targetNames.get(id) ?? id)
          .join('、')
        warnings.push(
          `共享 Skill「${entry.resource.name}」仍被 ${otherNames} 使用，已移除 ${target.name} 引用并保留文件：${entry.path}`,
        )
        return false
      }
      if (stillUsedBy.length && cleanShared) {
        sharedLedger.drop(entry.resource.id)
      }
      return cleanShared || !providedByPlugin
    }
    if (affected.get(entry.path)?.length) {
      sharedCleanupPaths.push(entry.path)
      if (!cleanShared) {
        warnings.push('共享 Skill 默认保留：' + entry.path)
        return false
      }
      return true
    }
    return !providedByPlugin
  }
}

export async function prepareSharedSkills({
  desired,
  entries,
  shared,
  ledger,
  owners,
  preferred,
  plugins,
  sharedPaths,
  skipped,
  warnings,
}: {
  desired: Map<string, Resource>
  entries: Entry[]
  shared: Entry[]
  ledger: Awaited<ReturnType<typeof openComponentLedger>>
  owners: Map<string, string[]>
  preferred: Set<string>
  plugins: Resource[]
  sharedPaths: Record<string, string>
  skipped: Record<string, string>
  warnings: string[]
}) {
  for (const [id, item] of desired) {
    const own = entries.find((e) => e.resource.id === id)
    const matches = shared.filter((e) => e.resource.name === item.name)
    if (!matches.length) continue
    if (own) {
      if (
        matches.some(
          (e) =>
            syncHash(e.resource) !== syncHash(own.resource) &&
            syncHash(e.resource) !== syncHash(item),
        )
      ) {
        const reason =
          item.name +
          ' 存在多个版本，需核对加载顺序：' +
          [own, ...matches].map((e) => e.path).join('、')
        warnings.push(reason)
        skipped[keyOf(item)] = reason
        desired.delete(id)
      }
      continue
    }
    if (matches.every((e) => syncHash(e.resource) === syncHash(item))) {
      desired.delete(id)
      const key = keyOf(item)
      sharedPaths[key] = matches[0].path
      const names = owners.get(key)
      if (names)
        ledger.records.set(key, {
          origin: 'reused',
          path: matches[0].path,
          hash: syncHash(item),
          owners: [
            ...new Set([...(ledger.records.get(key)?.owners ?? []), ...names]),
          ].sort(),
        })
      warnings.push(
        item.name +
          ' 已通过共享目录提供：' +
          matches.map((e) => e.path).join('、'),
      )
    } else {
      const explicitlySelected = (owners.get(keyOf(item)) ?? []).some(
        (name) => {
          const plugin = plugins.find((p) => p.name === name)
          return plugin && preferred.has(keyOf(plugin) + '/' + keyOf(item))
        },
      )
      if (!explicitlySelected) desired.delete(id)
      const reason =
        item.name +
        (explicitlySelected
          ? ' 将写入私有目录，仍需核对与共享版本的加载顺序：'
          : ' 在共享目录存在不同版本，需要核对：') +
        matches.map((e) => e.path).join('、')
      warnings.push(reason)
      skipped[keyOf(item)] = reason
    }
  }
  for (const entry of entries) {
    const key = keyOf(entry.resource)
    const item = desired.get(entry.resource.id)
    if (
      !owners.has(key) ||
      !item ||
      syncHash(item) === syncHash(entry.resource)
    )
      continue
    if (
      (entry.flat && Object.keys(item.files ?? {}).length > 1) ||
      (await actualPath(entry.path)) !==
        join(await actualPath(dirname(entry.path)), basename(entry.path))
    ) {
      desired.delete(entry.resource.id)
      skipped[key] = '须保留现有文件布局或符号链接，跳过覆盖 ' + entry.path
      warnings.push(skipped[key])
    }
  }
}
