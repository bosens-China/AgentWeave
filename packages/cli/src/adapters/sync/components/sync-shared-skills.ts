import type { Resource } from '@agentweave/protocol'
import { basename, dirname, join } from 'node:path'
import { actualPath, keyOf } from '../../files.js'
import { syncHash } from '../ledger/sync-baseline.js'
import type { Entry, openComponentLedger } from '../ledger/component-ledger.js'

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
