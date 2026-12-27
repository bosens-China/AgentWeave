import { object } from '../adapters/files.js'
import { readFile } from 'node:fs/promises'
import { resolveCandidateById } from '../central/resource.js'
import { errorMessage } from '../errors.js'
import { utf8Text } from '../central/validation.js'
import { parseKeyValuePairs, type CliContext } from '../cli-io.js'
import { handleGithubCommands } from './github.js'

const VALID_SCAN_KINDS = new Set(['skill', 'mcp', 'plugin', 'instructions'])

function formatConflictDetail(item: {
  status: string
  conflictWithRepository?: boolean
  repositoryComparison?: {
    pluginDifference?: {
      nonCoreOnly: boolean
      areas: string[]
    }
  }
  componentConflict?: string[]
  version?: string
  mcpTransport?: string
  mcpEndpoint?: string
  resource: {
    kind: string
    files?: Record<string, string>
    filePaths?: string[]
    fileCount?: number
    unsupported?: string[]
  }
}): string {
  const parts: string[] = []
  const pluginDiff = item.repositoryComparison?.pluginDifference
  if (item.conflictWithRepository) {
    if (pluginDiff?.nonCoreOnly) {
      parts.push(
        `仅 ${pluginDiff.areas.join('、')} 差异（核心一致，允许直接导入）`,
      )
    } else if (pluginDiff?.areas.length) {
      parts.push(`与中央仓库内容不同（${pluginDiff.areas.join('、')}）`)
    } else {
      parts.push('与中央仓库内容不同')
    }
  }
  if (item.componentConflict?.length) {
    parts.push(`组件版本不同：${item.componentConflict.join('、')}`)
  }
  if (item.status === 'conflict') {
    if (item.resource.kind === 'plugin') {
      const fileKeys =
        item.resource.filePaths ?? Object.keys(item.resource.files ?? {})
      const meta: string[] = []
      if (item.version) meta.push(`v${item.version}`)
      if (fileKeys.length) meta.push(`${fileKeys.length}文件`)
      if (fileKeys.some((k) => k.startsWith('rules/'))) meta.push('含rules')
      if (fileKeys.some((k) => k === 'hooks.json' || k.startsWith('hooks/'))) {
        meta.push('含hooks')
      }
      if (meta.length) parts.push(`多版本差异（${meta.join(' · ')}）`)
    } else if (item.resource.kind === 'mcp') {
      const meta = [item.mcpTransport, item.mcpEndpoint].filter(Boolean)
      if (meta.length) parts.push(`配置不同（${meta.join(' · ')}）`)
    } else if (item.resource.kind === 'skill') {
      const count =
        item.resource.fileCount ??
        item.resource.filePaths?.length ??
        Object.keys(item.resource.files ?? {}).length
      if (count) parts.push(`多版本差异（${count}文件）`)
    }
  } else if (
    item.resource.kind === 'plugin' &&
    item.resource.unsupported?.length
  ) {
    parts.push(`含原生扩展：${item.resource.unsupported.join('、')}`)
  }
  return parts.join('；')
}

export async function handleLocalCommands(
  command: string,
  args: string[],
  ctx: CliContext,
): Promise<boolean> {
  const { values, run, print, confirm } = ctx
  if (command === 'scan') {
    const kindFilters = values.kind?.length
      ? values.kind
          .flatMap((entry) => entry.split(/[,，]/u))
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean)
      : []
    for (const kind of kindFilters) {
      if (!VALID_SCAN_KINDS.has(kind)) {
        throw new Error(
          `未知的资源类型：${kind}（可选：skill、mcp、instructions、plugin）。`,
        )
      }
    }
    const kindSet = kindFilters.length ? new Set(kindFilters) : null
    const result = await run('scan', {
      record: true,
      targetIds: args.length ? args : undefined,
    })
    if (values.json) {
      print(
        kindSet
          ? {
              ...result,
              candidates: result.candidates.filter((item) =>
                kindSet.has(item.resource.kind),
              ),
              issues: result.issues.filter((item) => kindSet.has(item.kind)),
            }
          : result,
      )
      return true
    }
    const baseCandidates = values.all
      ? result.candidates
      : result.candidates.filter(
          (item) =>
            item.resource.kind !== 'instructions' &&
            !item.builtin &&
            item.status !== 'same',
        )
    const visibleCandidates = kindSet
      ? baseCandidates.filter((item) => kindSet.has(item.resource.kind))
      : baseCandidates
    const baseIssues = values.all
      ? result.issues
      : result.issues.filter(
          (item) => item.kind !== 'instructions' && !item.builtin,
        )
    const visibleIssues = kindSet
      ? baseIssues.filter((item) => kindSet.has(item.kind))
      : baseIssues
    const duplicateKeyCounts = new Map<string, number>()
    for (const item of visibleCandidates) {
      const k = `${item.resource.kind}:${item.resource.id.toLowerCase()}`
      duplicateKeyCounts.set(k, (duplicateKeyCounts.get(k) ?? 0) + 1)
    }
    const statusLabels: Record<string, string> = {
      new: '新增',
      conflict: '冲突',
      same: '已导入',
    }
    const lines = [
      ...result.warnings.map((warning) => `提示  ${warning}`),
      ...visibleCandidates.map((item) => {
        const {
          id,
          status,
          targetId,
          readers,
          physicalPath,
          localChange,
          resource,
          builtin,
        } = item
        const shortId = id.slice(0, 8)
        const conflictDetail = formatConflictDetail(item)
        const dupKey = `${resource.kind}:${resource.id.toLowerCase()}`
        const duplicateHint =
          status === 'new' && (duplicateKeyCounts.get(dupKey) ?? 0) > 1
            ? '重复副本（内容相同）'
            : undefined
        const localTag =
          localChange && status !== 'new'
            ? { added: '本机新增', updated: '本机已修改' }[localChange]
            : undefined
        return [
          shortId,
          resource.kind,
          resource.name,
          statusLabels[status] ?? status,
          readers?.join('、') || targetId,
          localTag,
          builtin ? '内置' : undefined,
          conflictDetail || duplicateHint,
          physicalPath,
        ]
          .filter(Boolean)
          .join('  ')
      }),
      ...visibleIssues.map(
        ({ id, targetId, kind, name, reason, editable, builtin }) =>
          `需处理  ${id.slice(0, 8)}  ${kind}  ${targetId}  ${name ?? kind}  ${reason}${builtin ? '  内置' : ''}${editable ? '  可编辑' : ''}`,
      ),
      ...result.localChanges.removed.map(
        ({ targetId, kind, key, resourceId, name }) =>
          `已移除  ${targetId}  ${kind}  ${key ?? resourceId}  ${name}`,
      ),
    ]
    if (visibleCandidates.length) {
      lines.push(
        `提示  可用前 8 位 ID 导入：agentweave import <ID>...（支持 --kind skill|mcp|plugin 过滤，--all 查看全部）`,
      )
    }
    print(lines)
    return true
  }
  if (command === 'source' && args[0] === 'files') {
    if (!args[1]) throw new Error('请提供扫描资源标识。')
    await run('scan')
    const result = await run('list-scan-files', { id: args[1] })
    print(values.json ? result : result.files)
    return true
  }
  if (command === 'source' && args[0] === 'read') {
    if (!args[1]) throw new Error('请提供扫描资源标识。')
    await run('scan')
    const result = await run('read-scan-source', {
      id: args[1],
      path: values.path,
    })
    if (values.json) {
      print(result)
      return true
    }
    print(
      result.binary ? '此文件为二进制内容，无法以文本查看。' : result.content,
    )
    return true
  }
  if (command === 'source' && args[0] === 'save') {
    if (!args[1]) throw new Error('请提供扫描资源标识。')
    if (!values.file) throw new Error('请使用 --file 指定要写入的内容文件。')
    if (!values.revision)
      throw new Error(
        '请使用 source read --json 读取文件，并传入该次读取的 --revision。',
      )
    const content = utf8Text(await readFile(values.file))
    await run('scan')
    const current = await run('read-scan-source', {
      id: args[1],
      path: values.path,
    })
    if (values.revision !== current.revision)
      throw new Error('文件已被修改，请重新读取后再保存。')
    if (!(await confirm(`保存修改到 ${current.name}（Agent 原始文件）？`)))
      return true
    const result = await run('save-scan-source', {
      id: args[1],
      path: values.path,
      revision: current.revision,
      content,
    })
    print(
      values.json
        ? result
        : result.updatedId
          ? `已保存修改到 ${current.name}，新导入标识：${result.updatedId}`
          : `已保存修改到 ${current.name}。`,
    )
    return true
  }
  if (command === 'import') {
    const replacements = new Set(values.replace || [])
    const selections = [...new Set([...args, ...replacements])].map((id) => ({
      id,
      replace: replacements.has(id),
    }))
    if (!selections.length)
      throw new Error('请从 agentweave scan 选择至少一项。')
    if (selections.some((item) => !item.replace)) {
      const scanned = await run('scan')
      for (const selection of selections) {
        if (selection.replace) continue
        try {
          const matched = resolveCandidateById(scanned.candidates, selection.id)
          if (
            matched.conflictWithRepository &&
            matched.repositoryComparison?.pluginDifference?.nonCoreOnly
          ) {
            selection.replace = true
          }
        } catch {
          // Let the import action report invalid or ambiguous IDs consistently.
        }
      }
    }
    const result = await run('import', { selections })
    print(values.json ? result : `已处理 ${selections.length} 项导入。`)
    return true
  }
  return false
}

export async function handleResourceCommands(
  command: string,
  args: string[],
  ctx: CliContext,
): Promise<boolean> {
  const { values, run, print, confirm } = ctx
  if (command === 'create') {
    const [kind, id] = args
    if (!id || !['skill', 'mcp', 'instructions'].includes(kind))
      throw new Error(
        '用法为 agentweave create skill|mcp|instructions ID，请查看 --help。',
      )
    const env = parseKeyValuePairs(values.env, '--env')
    const headers = parseKeyValuePairs(values.header, '--header')
    const result = await run('create-resource', {
      kind,
      id,
      tags: values.tag,
      description: values.description,
      text:
        values.file && kind !== 'mcp'
          ? await readFile(values.file, 'utf8')
          : undefined,
      transport: values.transport ?? (values.url ? 'streamable-http' : 'stdio'),
      command: values.command,
      args: values.arg,
      env,
      url: values.url,
      headers,
    })
    print(values.json ? result : `已创建 ${result.kind}:${result.id}。`)
    return true
  }
  if (command === 'save') {
    if (!args[0]) throw new Error('请提供资源 JSON 文件。')
    const file = args[0]
    try {
      const resource: unknown = JSON.parse(
        utf8Text(await readFile(file)).replace(/^\uFEFF/, ''),
      )
      const revision =
        values.revision ?? (object(resource) ? resource.revision : undefined)
      if (values.overwrite && (typeof revision !== 'string' || !revision))
        throw new Error('覆盖需要 show --json 导出的版本或 --revision REV。')
      if (values.overwrite && !(await confirm('用该文件覆盖中央资源？')))
        return true
      const result = await run('save-resource', {
        resource,
        replace: values.overwrite,
        fromFile: true,
        revision: values.overwrite ? revision : undefined,
      })
      print(values.json ? result : '已保存到中央仓库。')
      return true
    } catch (error) {
      throw new Error(`${file}：${errorMessage(error)}`, { cause: error })
    }
  }
  if (command === 'remove') {
    if (!args[0]) throw new Error('请提供资源标识。')
    if (!(await confirm('从中央仓库删除该资源？'))) return true
    await run('delete-resource', { key: args[0] })
    print(
      values.json
        ? { removed: true, key: args[0] }
        : `已从中央仓库删除 ${args[0]}（如需同时从各平台清理旧副本，请执行 agentweave prune --all --resource ${args[0]}）。`,
    )
    return true
  }
  if (command === 'github') {
    return handleGithubCommands(args, ctx)
  }
  return false
}
