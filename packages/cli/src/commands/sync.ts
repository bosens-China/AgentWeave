import { conflictingWrites, isSubsetOfConfirmed } from '@agentweave/protocol'
import type { ResourceKind, SyncChange, SyncPlan } from '@agentweave/protocol'
import { resolve } from 'node:path'
import type { CliContext } from '../cli-io.js'
import { errorMessage } from '../errors.js'

const validKinds = new Set<ResourceKind>([
  'skill',
  'mcp',
  'instructions',
  'plugin',
])

function parseKinds(raw: string[]): ResourceKind[] {
  const unique = [...new Set(raw)]
  const invalid = unique.filter((item) => !validKinds.has(item as ResourceKind))
  if (invalid.length)
    throw new Error(
      `未知的资源类型：${invalid.join('、')}（可选：skill、mcp、instructions、plugin）。`,
    )
  return unique as ResourceKind[]
}

function kindFromKey(key: string): ResourceKind | null {
  const leaf = key.includes('/') ? key.slice(key.lastIndexOf('/') + 1) : key
  const colon = leaf.indexOf(':')
  if (colon <= 0) return null
  const prefix = leaf.slice(0, colon)
  return validKinds.has(prefix as ResourceKind)
    ? (prefix as ResourceKind)
    : null
}

function inferKindsFromKeys(keys: string[]): ResourceKind[] {
  const kinds = new Set<ResourceKind>()
  for (const key of keys) {
    const kind = kindFromKey(key)
    if (kind) kinds.add(kind)
  }
  return [...kinds]
}

export async function handleProfileCommand(args: string[], ctx: CliContext) {
  const { values, run, print } = ctx
  if (!args[0]) {
    const { profiles } = await run('overview')
    if (values.json) return print(profiles)
    return print(
      profiles.length
        ? profiles.map(
            ({ targetId, kinds }) => `${targetId}  ${kinds.join('、')}`,
          )
        : '当前未设置启动检查范围。',
    )
  }
  const result = await run('set-profile', {
    targetId: args[0],
    kinds: args.slice(1) as ResourceKind[],
  })
  return print(values.json ? result : '已保存启动检查设置。')
}

export async function handleSyncCommand(args: string[], ctx: CliContext) {
  const { values, run, print, confirm, printPlan } = ctx
  const preferences = (values['prefer-component-on'] ?? []).map((entry) => {
    const split = entry.indexOf('=')
    if (split < 1 || split === entry.length - 1)
      throw new Error('--prefer-component-on 需要 AGENT=组件键。')
    return { id: entry.slice(0, split), key: entry.slice(split + 1) }
  })
  const shared = values['clean-shared-on'] ?? []
  const duplicates = values['clean-duplicates-on'] ?? []
  function validateTargets(ids: string[]) {
    for (const id of [
      ...shared,
      ...duplicates,
      ...preferences.map((p) => p.id),
      ...(values['remove-pi-override'] ? ['pi'] : []),
    ])
      if (!ids.includes(id))
        throw new Error('同步选项指定了未选中的目标：' + id)
  }
  function decisions(id: string, kinds: ResourceKind[]) {
    const preferred = [
      ...(values['prefer-component'] ?? []),
      ...preferences.filter((p) => p.id === id).map((p) => p.key),
    ]
    if (
      id === 'pi' &&
      values['remove-pi-override'] &&
      !kinds.includes('instructions')
    )
      throw new Error('清理 Pi 覆盖文件需要选中全局指令。')
    return {
      ...((values['clean-shared'] || shared.includes(id)) && {
        cleanShared: true,
      }),
      ...((values['clean-duplicates'] || duplicates.includes(id)) && {
        cleanDuplicates: true,
      }),
      ...(preferred.length && { preferComponents: preferred }),
      ...(id === 'pi' &&
        values['remove-pi-override'] && { removePiOverride: true }),
    }
  }
  const targetFlags = values.target ?? []
  const multiMode = Boolean(values.all) || targetFlags.length > 0

  if (multiMode) {
    const overview = await run('overview', { checkDrift: false })
    const detected = overview.targets.filter((target) => target.detected)
    const uniqueTargetFlags = [...new Set(targetFlags)]
    const selectedTargets = uniqueTargetFlags.length
      ? uniqueTargetFlags.map((id) => {
          const found = detected.find((target) => target.id === id)
          if (!found) throw new Error(`未检测到或未知的 Agent：${id}。`)
          return found
        })
      : detected
    if (!selectedTargets.length) throw new Error('未检测到可分发的本机 Agent。')

    validateTargets(selectedTargets.map((t) => t.id))
    if (values.revision && selectedTargets.length !== 1)
      throw new Error('--revision 只适用于单个目标的预览。')
    const explicitKeys = values.resource?.length
      ? [...new Set(values.resource)]
      : undefined
    const mode = explicitKeys ? 'selected' : 'reconcile'
    const requestedKinds = args.length
      ? parseKinds(args)
      : explicitKeys
        ? inferKindsFromKeys(explicitKeys)
        : [...validKinds]
    if (!requestedKinds.length)
      throw new Error(
        '无法从指定的资源键推断资源类型，请显式指定类型（skill、mcp、instructions、plugin）。',
      )

    const previews: {
      targetId: string
      kinds: ResourceKind[]
      keys?: string[]
      skippedKinds: ResourceKind[]
      plan: SyncPlan
    }[] = []
    const unsupportedTargets: {
      targetId: string
      skippedKinds: ResourceKind[]
    }[] = []

    for (const target of selectedTargets) {
      const kinds = requestedKinds.filter((kind) =>
        (target.deliveryKinds ?? target.kinds).includes(kind),
      )
      const skippedKinds = requestedKinds.filter(
        (kind) => !(target.deliveryKinds ?? target.kinds).includes(kind),
      )
      const targetKeys = explicitKeys?.filter((key) => {
        const kind = kindFromKey(key)
        return !kind || kinds.includes(kind)
      })
      if (!kinds.length || targetKeys?.length === 0) {
        unsupportedTargets.push({ targetId: target.id, skippedKinds })
        continue
      }
      const plan = await run('preview-sync', {
        ...decisions(target.id, kinds),
        targetId: target.id,
        kinds,
        mode,
        keys: targetKeys,
      })
      if (values.revision && plan.revision !== values.revision)
        throw new Error('同步预览已过期，请重新预览。')
      previews.push({
        targetId: target.id,
        kinds,
        keys: targetKeys,
        skippedKinds,
        plan,
      })
    }

    const collisions = conflictingWrites(previews.map((p) => p.plan))
    if (collisions.length)
      throw new Error(
        '多个目标对同一位置的写入不同，请先处理冲突：' + collisions.join('、'),
      )
    const actionable = previews.filter(
      ({ plan }) => plan.changes.length > 0 || plan.tracking,
    )
    if (!values.json) {
      for (const { targetId, skippedKinds } of unsupportedTargets) {
        print(`\n${targetId}`)
        print(
          skippedKinds.length
            ? `跳过不支持的类型  ${skippedKinds.join('、')}`
            : '无匹配的资源可分发。',
        )
      }
      for (const { targetId, skippedKinds, plan } of previews) {
        print(`\n${targetId}`)
        if (skippedKinds.length)
          print(`跳过不支持的类型  ${skippedKinds.join('、')}`)
        printPlan(plan)
      }
    }
    if (!values.apply || !actionable.length) {
      if (values.json)
        print(previews.map(({ targetId, plan }) => ({ targetId, ...plan })))
      return
    }
    if (!(await confirm(`应用以上变更到 ${actionable.length} 个平台？`))) return

    const results: Array<{
      targetId: string
      status: 'applied' | 'unchanged' | 'failed'
      changes?: SyncChange[]
      warnings?: string[]
      error?: string
    }> = []
    for (const { targetId, plan } of previews) {
      if (!plan.changes.length && !plan.tracking) {
        results.push({
          targetId,
          status: 'unchanged',
          changes: [],
          warnings: plan.warnings,
        })
      }
    }
    for (const { targetId, kinds, keys: targetKeys, plan } of actionable) {
      try {
        const applied = await run('apply-sync', {
          ...decisions(targetId, kinds),
          targetId,
          kinds,
          mode,
          keys: targetKeys,
          revision: plan.revision,
        })
        results.push({ targetId, status: 'applied', ...applied })
      } catch (error) {
        const message = errorMessage(error)
        if (
          message.includes('预览已过期') &&
          results.some((r) => r.status === 'applied')
        ) {
          try {
            const refreshed = await run('preview-sync', {
              ...decisions(targetId, kinds),
              targetId,
              kinds,
              mode,
              keys: targetKeys,
            })
            if (!refreshed.changes.length && !refreshed.tracking) {
              results.push({
                targetId,
                status: 'unchanged',
                changes: [],
                warnings: refreshed.warnings,
              })
              continue
            }
            if (isSubsetOfConfirmed(refreshed.changes, plan.changes)) {
              const applied = await run('apply-sync', {
                ...decisions(targetId, kinds),
                targetId,
                kinds,
                mode,
                keys: targetKeys,
                revision: refreshed.revision,
              })
              results.push({ targetId, status: 'applied', ...applied })
              continue
            }
            results.push({
              targetId,
              status: 'failed',
              error: '共享目录或目标文件已变更且产生新写入，请重新预览后确认。',
            })
            continue
          } catch (retryError) {
            results.push({
              targetId,
              status: 'failed',
              error: errorMessage(retryError),
            })
            continue
          }
        }
        results.push({ targetId, status: 'failed', error: message })
      }
    }
    const failed = results.filter((item) => item.status === 'failed')
    if (failed.length) process.exitCode = 1
    if (values.json) return print(results)
    const appliedIds = results
      .filter((item) => item.status === 'applied')
      .map((item) => item.targetId)
    const unchangedIds = results
      .filter((item) => item.status === 'unchanged')
      .map((item) => item.targetId)
    const summary: string[] = []
    if (appliedIds.length)
      summary.push(`已完成分发（${appliedIds.join('、')}）`)
    if (unchangedIds.length)
      summary.push(`已一致（${unchangedIds.join('、')}）`)
    for (const item of failed)
      summary.push(`失败  ${item.targetId}  ${item.error}`)
    return print(summary)
  }

  const targetId = args[0]
  if (!targetId) throw new Error('请选择目标 Agent。')
  validateTargets([targetId])
  const rawKinds = args.length > 1 ? parseKinds(args.slice(1)) : []
  let inferredKinds =
    !rawKinds.length && values.resource?.length
      ? inferKindsFromKeys(values.resource)
      : rawKinds
  if (!inferredKinds.length && !values.resource?.length) {
    const { targets } = await run('overview', { checkDrift: false })
    const target = targets.find((t) => t.id === targetId && t.detected)
    if (!target) throw new Error('未检测到或未知的 Agent：' + targetId)
    inferredKinds = target.deliveryKinds ?? target.kinds
  }
  const request = {
    ...decisions(targetId, inferredKinds),
    targetId,
    kinds: inferredKinds,
    mode: values.resource ? 'selected' : 'reconcile',
    keys: values.resource,
  }
  const plan = await run('preview-sync', request)
  if (values.revision && plan.revision !== values.revision)
    throw new Error('同步预览已过期，请重新预览。')
  if (
    values.json &&
    (!values.apply || (!plan.changes.length && !plan.tracking))
  )
    return print(plan)
  if (!values.json) printPlan(plan)
  if (
    !values.apply ||
    (!plan.changes.length && !plan.tracking) ||
    !(await confirm('应用列出的同步变更？'))
  )
    return
  const result = await run('apply-sync', {
    ...request,
    revision: plan.revision,
  })
  return print(values.json ? result : '已完成同步。')
}

export async function handleDistributeCommand(ctx: CliContext) {
  const { values, run, print, confirm, printPlan } = ctx
  const targetId = values.target?.[0]
  if (!values.from || !targetId)
    throw new Error(
      '请使用 --from 指定 npm 包目录，并用 --target 指定目标 Agent。',
    )
  const request = {
    from: resolve(values.from),
    targetId,
    overwrite: values.overwrite,
    preferComponents: values['prefer-component'],
    cleanDuplicates: values['clean-duplicates'],
    cleanShared: values['clean-shared'],
  }
  const plan = await run('preview-bundle', request)
  if (!values.json) {
    print(
      `${plan.packageName}@${plan.packageVersion}  ${plan.resourceCount} 项资源`,
    )
    printPlan(plan)
  }
  if (!values.apply || !plan.resourceCount) {
    if (values.json) print(plan)
    return
  }
  if (values.revision && values.revision !== plan.revision)
    throw new Error('分发预览已过期，请重新预览。')
  if (!(await confirm('导入到中央仓库并应用列出的分发变更？'))) return
  const result = await run('apply-bundle', {
    ...request,
    revision: plan.revision,
  })
  return print(values.json ? result : '已导入并分发 npm 包资源。')
}
