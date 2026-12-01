import type {
  Resource,
  SyncChange,
  SyncNotice,
  SyncPlan,
} from '@agentweave/protocol'
import { homedir } from 'node:os'
import { resolve, join, dirname, basename } from 'node:path'
import { readFile } from 'node:fs/promises'
import { errorMessage } from '../errors.js'
import { baselineSlot, localRisk, syncHash } from './sync-baseline.js'
import { sharedConsumers } from './shared-paths.js'
import { planNativeDelivery } from './native-delivery.js'
import { describeDelivery } from './plugin-delivery.js'
import {
  openComponentLedger,
  retireComponents,
  isManagedComponent,
  recordChanges,
  type Entry,
} from './component-ledger.js'
import {
  relocateServer,
  runtimeTree,
  runtimeLauncherVersion,
} from './plugin-runtime.js'
import { planComponents } from './sync-components.js'
import type {
  FileOperation,
  PluginOperation,
  SectionPlan,
  SyncBaselines,
  SyncOptions,
} from './types.js'
import {
  actualPath,
  readTree,
  applyFileOperations,
  fingerprint,
  keyOf,
  object,
  underSyncLock,
  validResourceId,
  pathState,
  optional,
} from './files.js'
import { planInstructions, readInstructions } from './instructions.js'
import { planMcp, readMcp } from './mcp.js'
import { applyPluginOperations, readPlugins } from './plugins.js'
import { planSkills, readSkills, sharedSkillWarnings } from './skills.js'
import { resolveTargets, targetFor } from './targets.js'

async function buildSyncPlan({
  home = homedir(),
  targetId,
  kinds,
  keys,
  mode = keys === undefined ? 'reconcile' : 'selected',
  baselines = {},
  resources,
  cleanShared = false,
  cleanDuplicates = false,
  preferComponents = [],
  removePiOverride = false,
}: SyncOptions) {
  home = resolve(home)
  const targets = await resolveTargets({ home })
  const target = targetFor(targets, targetId)
  if (
    !Array.isArray(kinds) ||
    !kinds.length ||
    kinds.some((kind) => kind !== 'plugin' && !target.kinds.includes(kind))
  ) {
    throw new Error(`${target.name} 无法同步所选的资源类型`)
  }
  if (!Array.isArray(resources)) throw new Error('中央仓库资源列表无效')
  if (mode !== 'selected' && mode !== 'reconcile')
    throw new Error('同步模式无效')
  const selective = mode === 'selected'
  if (
    selective &&
    (!Array.isArray(keys) ||
      !keys.length ||
      keys.some((k) => typeof k !== 'string'))
  )
    throw new Error('请至少选择一项要分发的资源')
  const selectedKeys = new Set(selective ? keys : [])
  const candidates = new Map(
    resources.map((resource) => [keyOf(resource), resource]),
  )
  for (const resource of resources) {
    if (resource.kind !== 'plugin') continue
    for (const component of resource.components ?? [])
      candidates.set(`${keyOf(resource)}/${keyOf(component)}`, component)
  }
  if (selective && [...selectedKeys].some((key) => !candidates.has(key))) {
    throw new Error('所选资源已变化，请刷新后重试')
  }
  const requestedPlugins = kinds.includes('plugin')
    ? resources.filter(
        (r) =>
          r.kind === 'plugin' && (!selective || selectedKeys.has(keyOf(r))),
      )
    : []
  const syncKinds = [...new Set(kinds)].sort()
  const choices = new Set<string>()
  const preferred = new Set(preferComponents)
  const ledger = await openComponentLedger(home, targetId)
  const extraKinds = new Set<Resource['kind']>()
  if (kinds.includes('plugin')) {
    for (const kind of ['skill', 'mcp'] as const) {
      const needed =
        requestedPlugins.some((p) =>
          p.components?.some((c) => c.kind === kind),
        ) || [...ledger.records.keys()].some((k) => k.startsWith(kind + ':'))
      if (target.kinds.includes(kind) && needed && !syncKinds.includes(kind)) {
        syncKinds.push(kind)
        extraKinds.add(kind)
      }
    }
  }
  const sharedPaths: Record<string, string> = {}
  const packaged = new Set<string>()
  const intactPackages = new Set<string>()
  const owners = new Map<string, string[]>()
  const protectedPlugins = new Set<string>()
  const sharedCleanupPaths: string[] = []
  const changes: SyncChange[] = []
  const warnings: string[] = []
  // 其他平台的提示可能在同一批分发中变化，不能让已确认的写入计划失效。
  const advisoryWarnings: string[] = []
  for (const plugin of requestedPlugins) {
    if (!target.plugin) {
      warnings.push(plugin.name + ' → ' + target.name + '：拆分为独立组件')
      for (const name of plugin.unsupported ?? [])
        warnings.push(plugin.name + '：跳过 ' + name)
      if (!plugin.components?.length)
        warnings.push(plugin.name + ' 没有可独立分发的组件')
    }
    for (const c of plugin.components ?? []) {
      if (c.kind === 'skill' || c.kind === 'mcp') {
        selectedKeys.add(keyOf(plugin) + '/' + keyOf(c))
        if (!target.kinds.includes(c.kind))
          warnings.push(plugin.name + '：目标无法加载 ' + keyOf(c))
      } else if (!target.plugin)
        warnings.push(plugin.name + '：跳过 ' + keyOf(c))
    }
  }
  const skipped: Record<string, string> = {}
  const operations: FileOperation[] = []
  const pluginOperations: PluginOperation[] = []
  const selectedResources = selective
    ? resources.filter((r) => selectedKeys.has(keyOf(r)))
    : resources
  if (
    selective &&
    (keys ?? []).some((key) => !kinds.includes(candidates.get(key)!.kind))
  ) {
    throw new Error('所选资源与本次同步类型不一致')
  }
  if (selective) {
    for (const key of selectedKeys) {
      const component = candidates.get(key)!
      if (key.includes('/') && component.kind === 'instructions')
        selectedResources.push(component)
    }
  }
  const notices: SyncNotice[] = []
  const updates: Record<string, SyncBaselines[string] | null> = {}
  const consumers = sharedConsumers(targets, target)
  const provided: NonNullable<SectionPlan['provided']> = []
  function installedProviders(
    entries: { resource: Resource; enabled?: boolean; provided?: Resource[] }[],
    planned: SyncChange[],
  ) {
    const changed = new Set(planned.map((c) => c.key.toLowerCase()))
    for (const entry of entries) {
      if (
        entry.enabled === false ||
        changed.has(keyOf(entry.resource).toLowerCase())
      )
        continue
      for (const component of entry.provided ?? entry.resource.components ?? [])
        provided.push({ plugin: entry.resource.name, resource: component })
    }
  }
  const plugins = resources
    .filter((r) => r.kind === 'plugin')
    .sort((a, b) => a.id.localeCompare(b.id))
  if (
    target.plugin &&
    !syncKinds.includes('plugin') &&
    syncKinds.some((kind) => kind === 'skill' || kind === 'mcp')
  ) {
    try {
      const snapshot = await readPlugins(target)
      warnings.push(...snapshot.warnings)
      installedProviders(snapshot.entries, [])
    } catch (error) {
      warnings.push(
        `无法核对 ${target.name} 的插件组件，本次按独立资源处理：${errorMessage(error)}`,
      )
    }
  }
  const activeRuntime = new Set<string>()
  const runtimeTrees = new Map<string, Resource>()
  const runtimeOf = new Map<Resource, string>()
  let skills: ReturnType<typeof readSkills> | undefined
  let shared:
    | Promise<Awaited<ReturnType<typeof readSkills>>['entries']>
    | undefined
  let mcp: ReturnType<typeof readMcp> | undefined
  const sharedRead = () =>
    (shared ??= Promise.all(
      target.sharedSkills.map((path) => readSkills(path, target)),
    ).then((groups) => groups.flatMap((s) => s.entries)))
  const skillRead = () => (skills ??= readSkills(target.skills, target))
  const mcpRead = () => (mcp ??= readMcp(target))
  for (const kind of [...syncKinds].sort(
    (a, b) => Number(b === 'plugin') - Number(a === 'plugin'),
  )) {
    if (kind === 'plugin' && !target.plugin) continue
    const desired = new Map<string, Resource>()
    for (const resource of selectedResources) {
      if (extraKinds.has(kind) || !object(resource) || resource.kind !== kind)
        continue
      if (!validResourceId(resource.id)) {
        const reason = `「${resource.name}」的资源标识无效，跳过分发：${resource.id}`
        warnings.push(reason)
        skipped[keyOf(resource)] = reason
        continue
      }
      if (desired.has(resource.id))
        throw new Error(`中央仓库中存在重复资源：${keyOf(resource)}`)
      desired.set(resource.id, resource)
    }
    let section: SectionPlan
    const componentKeys =
      selective || extraKinds.has(kind) ? selectedKeys : undefined
    let entries: Entry[] = []
    let nativeMcp: Record<string, unknown> = {}
    const restore = new Map<string, Record<string, unknown>>()
    const retiring = new Set<string>()
    const unconvertible = new Set<string>()
    const managed = (entry: Entry, owners?: string[]) =>
      isManagedComponent(ledger, entry, plugins, owners)
    function components(
      local: Entry[],
      shared: Entry[],
      affected = new Map<string, string[]>(),
    ) {
      entries = local
      const available = plugins
        .filter((p) => !protectedPlugins.has(p.id))
        .map((plugin) => ({
          ...plugin,
          components: (plugin.components ?? []).flatMap((item) => {
            if (
              item.kind !== kind ||
              kind !== 'mcp' ||
              (componentKeys &&
                !componentKeys.has(keyOf(plugin) + '/' + keyOf(item))) ||
              provided.some(
                (p) =>
                  p.plugin === plugin.name && keyOf(p.resource) === keyOf(item),
              )
            )
              return [item]
            try {
              const root = join(
                home,
                '.agentweave',
                'runtime',
                fingerprint([
                  plugin.files,
                  plugin.modes ?? {},
                  runtimeLauncherVersion,
                ]),
              )
              const portable = relocateServer(plugin, item, root)
              if (portable !== item) {
                runtimeTrees.set(root, plugin)
                runtimeOf.set(portable, root)
              }
              return [portable]
            } catch (error) {
              warnings.push(
                plugin.name + ' / ' + item.name + '：' + errorMessage(error),
              )
              skipped[keyOf(plugin) + '/' + keyOf(item)] = errorMessage(error)
              unconvertible.add(keyOf(item))
              return []
            }
          }),
        }))
      const { duplicates, allowUntracked } = planComponents({
        kind: kind as 'skill' | 'mcp',
        desired,
        plugins: available,
        provided,
        entries: [...local, ...shared],
        readOnlyEntries: new Set(shared),
        selectedKeys: componentKeys,
        targetId,
        baselines,
        notices,
        affected,
        owners,
        choices,
        preferred,
        managed,
        cleanDuplicates,
      })
      retireComponents({
        kind,
        ledger,
        requestedPlugins,
        plugins,
        includePlugins: kinds.includes('plugin'),
        selective,
        local,
        affected,
        cleanShared,
        desired,
        owners,
        retiring,
        restore,
        warnings,
        sharedCleanupPaths,
      })
      return (entry: Entry) => {
        const key = keyOf(entry.resource)
        if (retiring.has(key)) return true
        if (unconvertible.has(key) || skipped[key]) return false
        const record = ledger.records.get(key)
        if (duplicates.has(entry)) return record?.origin !== 'replaced'
        return !record && allowUntracked(entry)
      }
    }
    if (kind === 'skill') {
      const snapshot = await skillRead()
      const shared = await sharedRead()
      warnings.push(...snapshot.warnings)
      const affected = new Map(
        await Promise.all(
          snapshot.entries.map(
            async (e) => [e.path, await consumers(kind, e.path)] as const,
          ),
        ),
      )
      const allow = components(snapshot.entries, shared, affected)
      for (const [id, item] of desired) {
        const own = snapshot.entries.find((e) => e.resource.id === id)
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
                ...new Set([
                  ...(ledger.records.get(key)?.owners ?? []),
                  ...names,
                ]),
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
      for (const entry of snapshot.entries) {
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
      section = await planSkills(
        target,
        snapshot,
        desired,
        (entry) => {
          if (!allow(entry)) return false
          if (
            affected.get(entry.path)?.length ||
            target.skills === join(home, '.agents/skills')
          ) {
            sharedCleanupPaths.push(entry.path)
            if (!cleanShared) {
              warnings.push('共享 Skill 默认保留：' + entry.path)
              return false
            }
          }
          return true
        },
        warnings,
      )
      advisoryWarnings.push(
        ...(await sharedSkillWarnings(
          target,
          targets,
          snapshot.entries,
          desired,
        )),
      )
      if (target.sharedSkills.length) {
        warnings.push(
          `${target.name} 还会读取共享的 Skills。本次同步对齐 ${target.skills}，共享位置为 ${target.sharedSkills.join('、')}`,
        )
      }
    } else if (kind === 'mcp') {
      const snapshot = await mcpRead()
      warnings.push(...snapshot.warnings)
      if (target.legacyMcp) {
        try {
          const legacy = await readMcp(target, target.legacyMcp)
          advisoryWarnings.push(...legacy.warnings)
          const ids = Object.keys(legacy.section).sort()
          if (ids.length)
            advisoryWarnings.push(
              `Devin 仍可能从旧配置 ${target.legacyMcp.path} 加载 MCP：${ids.join('、')}。本次同步仅修改 ${target.mcp!.path}。`,
            )
        } catch (error) {
          advisoryWarnings.push(
            `无法核对 Windsurf 的旧 MCP 配置：${errorMessage(error)}`,
          )
        }
      }
      nativeMcp = snapshot.section
      const allowDelete = components([...snapshot.entries.values()], [])
      section = planMcp(
        target,
        snapshot,
        desired,
        allowDelete,
        warnings,
        restore,
      )
      for (const item of desired.values()) {
        if (section.skipped?.[keyOf(item)]) continue
        const root = runtimeOf.get(item)
        if (root) activeRuntime.add(root)
      }
    } else if (kind === 'instructions') {
      section = planInstructions(
        target,
        await readInstructions(target),
        desired,
        selective,
        warnings,
      )
    } else {
      const native = await planNativeDelivery({
        target,
        desired,
        selective,
        ledger,
        warnings,
        skipped,
        preferred,
        choices,
        readSkills: async () => [
          ...(await skillRead()).entries,
          ...(await sharedRead()),
        ],
        readMcp: async () => {
          const snapshot = await mcpRead()
          return [
            ...snapshot.entries.values(),
            ...snapshot.invalidEntries.map(({ id }) => ({
              resource: { kind: 'mcp' as const, id, name: id },
            })),
          ]
        },
      })
      const { snapshot } = native
      section = native.section
      entries = snapshot.entries
      for (const key of native.retiring) retiring.add(key)
      for (const id of native.packaged) packaged.add(id)
      for (const id of native.intactPackages) intactPackages.add(id)
      for (const id of native.protectedPlugins) protectedPlugins.add(id)
      for (const p of desired.values()) owners.set(keyOf(p), [p.name])
      installedProviders(snapshot.entries, section.changes)
      provided.push(...(section.provided ?? []))
      notices.push(...(section.notices ?? []))
    }
    await recordChanges({
      section,
      kind,
      retiring,
      ledger,
      entries,
      nativeMcp,
      owners,
    })
    for (const { id, path, local } of section.aligned ?? []) {
      const key = kind + ':' + id
      const names = owners.get(key)
      if (names && !skipped[key] && !retiring.has(key)) {
        const old = ledger.records.get(key)
        ledger.records.set(key, {
          ...(old ?? { origin: 'reused', path, hash: local }),
          owners: [...new Set([...(old?.owners ?? []), ...names])].sort(),
        })
      }
      updates[baselineSlot(targetId, kind, id, path)] = {
        local,
        central: syncHash(desired.get(id)!),
      }
    }
    for (const {
      beforeHash,
      afterHash,
      afterPath,
      ...change
    } of section.changes) {
      const id = change.key.slice(kind.length + 1)
      const slot = baselineSlot(targetId, kind, id, change.path)
      const item = desired.get(id)
      const central = item ? syncHash(item) : undefined
      const risk = localRisk(baselines[slot], beforeHash, central)
      // Exact duplicates can be safely removed even without an earlier baseline.
      const duplicate = notices.find(
        (n) =>
          n.reason === 'providedByPlugin' &&
          !n.retained &&
          n.kind === kind &&
          n.path === change.path &&
          (kind === 'skill' || n.key === change.key),
      )
      if (risk && !duplicate) change.localRisk = risk
      change.physicalPath = await actualPath(change.path)
      const shared = await consumers(kind, change.path)
      if (shared.length) change.affectedTargets = shared
      change.contentHash ??= fingerprint([beforeHash, afterHash])
      if (duplicate)
        change.contentHash = fingerprint([change.contentHash, duplicate])
      changes.push(change)
      if (afterPath) updates[slot] = null
      const destination = afterPath
        ? baselineSlot(targetId, kind, id, afterPath)
        : slot
      updates[destination] =
        afterHash && central ? { local: afterHash, central } : null
    }
    operations.push(...section.operations)
    pluginOperations.push(...(section.pluginOperations ?? []))
    if (section.skipped) Object.assign(skipped, section.skipped)
  }
  for (const [root, plugin] of runtimeTrees) {
    if (!activeRuntime.has(root)) continue
    const tree = runtimeTree(plugin)
    const state = await pathState(root)
    if (state) {
      const existing = await readTree(root)
      if (
        fingerprint([existing.files, existing.modes ?? {}]) !==
        fingerprint([tree.files, tree.modes])
      )
        throw new Error('插件运行目录已变化：' + root)
    } else {
      operations.unshift({ path: root, expected: null, ...tree })
      changes.push({
        key: keyOf(plugin),
        kind: 'mcp',
        detail: 'runtime',
        name: plugin.name + ' 运行文件',
        path: root,
        action: 'add',
        contentHash: fingerprint([plugin.files, plugin.modes]),
      })
    }
  }
  const ledgerWrite = ledger.operation()
  if (ledgerWrite) operations.push(ledgerWrite)
  const clearPending =
    target.plugin &&
    kinds.includes('plugin') &&
    !pluginOperations.length &&
    ledger.pending.size > 0 &&
    [...ledger.pending].every(
      ([key, entry]) => ledger.records.get(key)?.hash === entry.hash,
    )
  if (clearPending) operations.push(await ledger.clearPending())
  const tracking = Boolean(ledgerWrite || clearPending)
  let piOverridePath: string | undefined
  if (target.id === 'pi' && syncKinds.includes('instructions')) {
    const path = join(target.root, 'AGENTS.override.md')
    const bytes = await optional(readFile, path)
    if (bytes !== null) {
      piOverridePath = path
      if (removePiOverride) {
        changes.push({
          action: 'delete',
          kind: 'instructions',
          key: 'instructions:pi-override',
          name: 'Pi 自定义指令 AGENTS.override.md',
          path,
          contentHash: fingerprint(bytes.toString('base64')),
        })
        operations.push({
          path,
          expected: await pathState(path),
          beforeFingerprint: fingerprint(bytes.toString('utf8')),
        })
      } else {
        warnings.push(
          `Pi 优先读取 ${path}，分发到 AGENTS.md 的指令可能不生效。该文件默认保留，可选择删除。`,
        )
      }
    }
  }
  const affectedTargets = [
    ...new Set(
      changes.length
        ? [target.name, ...changes.flatMap((c) => c.affectedTargets ?? [])]
        : [],
    ),
  ]
  const deliveries = requestedPlugins.map((p) =>
    describeDelivery(p, target, {
      packaged,
      intactPackages,
      owners,
      provided,
      protectedPlugins,
      changes,
      notices,
      skipped,
      shared: sharedPaths,
      warnings,
    }),
  )
  const messages = [...new Set(warnings)]
  const revision = fingerprint({
    home,
    targetId,
    syncKinds,
    deliveries,
    decisions: [cleanShared, cleanDuplicates, [...preferred].sort()],
    keys: selective ? [...selectedKeys].sort() : null,
    changes,
    notices,
    updates,
    messages,
    affectedTargets,
    operations,
    pluginOperations,
  })
  return {
    target,
    ledger,
    operations,
    pluginOperations,
    skipped,
    updates,
    output: {
      changes,
      ...(deliveries.length && { deliveries }),
      ...(Object.keys(sharedPaths).length && { sharedSkills: sharedPaths }),
      ...(tracking && { tracking: true }),
      ...(choices.size && { choices: [...choices] }),
      ...(sharedCleanupPaths.length && { sharedCleanupPaths }),
      notices,
      warnings: [...new Set([...messages, ...advisoryWarnings])],
      affectedTargets,
      ...(piOverridePath && { piOverridePath }),
      revision,
    },
  }
}

export async function inspectSyncPlan(
  options: SyncOptions,
): Promise<{ plan: SyncPlan; skipped: Record<string, string> }> {
  const built = await buildSyncPlan(options)
  return { plan: built.output, skipped: built.skipped }
}

export async function previewSync(options: SyncOptions): Promise<SyncPlan> {
  return (await buildSyncPlan(options)).output
}

export async function applySync({
  revision,
  recordBaselines,
  ...options
}: SyncOptions & {
  revision: string
  recordBaselines?: (
    updates: Record<string, SyncBaselines[string] | null>,
  ) => void
}): Promise<SyncPlan> {
  const home = resolve(options.home ?? homedir())
  if (typeof revision !== 'string' || !revision)
    throw new Error('请先预览并确认本次同步')
  return underSyncLock(home, async () => {
    const plan = await buildSyncPlan({ ...options, home })
    if (revision !== plan.output.revision)
      throw new Error('预览已过期，请重新预览同步差异')
    let operations = plan.operations
    if (plan.pluginOperations.length) {
      const checkpoint = await plan.ledger.checkpoint()
      await applyFileOperations(home, [checkpoint])
      const mcpPath = plan.target.mcp?.path
      const includesMcp = operations.some(
        (operation) => operation.path === mcpPath,
      )
      const servers = includesMcp
        ? fingerprint((await readMcp(plan.target)).section)
        : undefined
      await applyPluginOperations(plan.target, plan.pluginOperations)
      if (includesMcp) {
        const fresh = await buildSyncPlan({ ...options, home })
        const newServers = fingerprint((await readMcp(plan.target)).section)
        const fileChanges = (changes: SyncChange[]) =>
          changes.filter((change) => change.kind !== 'plugin')
        if (
          servers !== newServers ||
          fingerprint(fileChanges(plan.output.changes)) !==
            fingerprint(fileChanges(fresh.output.changes))
        ) {
          throw new Error('插件已同步，其他资源已变化，请重新预览。')
        }
        const updated = fresh.operations.find(
          (operation) => operation.path === mcpPath,
        )
        if (!updated) throw new Error('插件已同步，请重新预览 MCP 变更。')
        operations = operations.map((operation) =>
          operation.path === mcpPath ? updated : operation,
        )
      }
    }
    await applyFileOperations(home, operations)
    if (plan.pluginOperations.length) {
      await applyFileOperations(home, [await plan.ledger.clearPending()])
    }
    recordBaselines?.(plan.updates)
    return plan.output
  })
}
