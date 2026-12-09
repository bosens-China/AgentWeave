import { object } from '../adapters/files.js'
import { readFile } from 'node:fs/promises'
import { stdin, stdout } from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import { errorMessage } from '../errors.js'
import { utf8Text } from '../central/validation.js'
import { parseKeyValuePairs, type CliContext } from '../cli-io.js'

const VALID_SCAN_KINDS = new Set(['skill', 'mcp', 'plugin', 'instructions'])

function formatConflictDetail(item: {
  status: string
  conflictWithRepository?: boolean
  componentConflict?: string[]
  version?: string
  mcpTransport?: string
  mcpEndpoint?: string
  resource: {
    kind: string
    files?: Record<string, string>
  }
}): string {
  const parts: string[] = []
  if (item.conflictWithRepository) parts.push('与中央仓库内容不同')
  if (item.componentConflict?.length) {
    parts.push(`组件版本不同：${item.componentConflict.join('、')}`)
  }
  if (item.status === 'conflict') {
    if (item.resource.kind === 'plugin') {
      const fileKeys = Object.keys(item.resource.files ?? {})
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
      const count = Object.keys(item.resource.files ?? {}).length
      if (count) parts.push(`多版本差异（${count}文件）`)
    }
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
  const { values, run, print, confirm, question, chooseCandidates } = ctx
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
    print(values.json ? { removed: true } : '已从中央仓库删除。')
    return true
  }
  if (command === 'github' && args[0] === 'list') {
    const { sources } = await run('overview')
    if (values.json) {
      print(sources)
      return true
    }
    print(
      sources.length
        ? sources.map(
            ({ id, url, revision, keys }) =>
              `${id}  ${url}  ${revision.slice(0, 8)}  ${keys.length} 项资源`,
          )
        : '还没有添加 GitHub 来源。',
    )
    return true
  }
  if (command === 'github' && args[0] === 'preview') {
    const preview = await run('preview-github', { url: args[1] })
    if (values.json) {
      print(preview)
      return true
    }
    const visibleGithubCandidates = values.all
      ? preview.candidates
      : preview.candidates.filter((item) => item.status !== 'same')
    print([
      `版本  ${preview.revision.slice(0, 8)}`,
      ...preview.warnings.map((warning) => `提示  ${warning}`),
      ...visibleGithubCandidates.map(
        ({ id, status, resource }) =>
          `${id}  ${resource.kind}  ${resource.name}  ${status}`,
      ),
    ])
    return true
  }
  if (command === 'github' && args[0] === 'add') {
    const explicitIds = args.slice(2)
    const replacements = new Set(values.replace || [])
    if (explicitIds.length || replacements.size) {
      const selections = [...new Set([...explicitIds, ...replacements])].map(
        (id) => ({ id, replace: replacements.has(id) }),
      )
      const result = await run('add-github', {
        url: args[1],
        revision: values.revision,
        selections,
      })
      print(values.json ? result : `已添加 GitHub 来源 ${result.id}。`)
      return true
    }
    const { url, revision, candidates, warnings } = await run(
      'preview-github',
      { url: args[1] },
    )
    for (const warning of warnings)
      console.error(stripVTControlCharacters(`提示  ${warning}`))
    const selections = await chooseCandidates(candidates, 'github')
    if (!selections.length) {
      print(values.json ? { added: false, warnings } : '未添加资源。')
      return true
    }
    const result = await run('add-github', { url, revision, selections })
    print(values.json ? result : `已添加 GitHub 来源 ${result.id}。`)
    return true
  }
  if (command === 'github' && args[0] === 'check') {
    const rows = await run('check-github')
    const status = { current: '已是最新', update: '有更新', error: '检查失败' }
    print(
      values.json
        ? rows
        : rows.map(
            ({ id, url, status: state, error }) =>
              `${id}  ${url}  ${error || status[state]}`,
          ),
    )
    return true
  }
  if (command === 'github' && args[0] === 'sync') {
    const source = { id: args[1] }
    const preview = await run('preview-github-update', source)
    if (!values.json) {
      print(`版本  ${preview.revision.slice(0, 8)}`)
      if (preview.changes.length) {
        for (const change of preview.changes)
          print(`${change.action}  ${change.key}`)
      } else {
        print('仅更新来源版本记录')
      }
      if (preview.shared) print(preview.shared.message)
    }
    if (
      preview.shared &&
      !values['replace-shared'] &&
      (!stdin.isTTY || values.json)
    ) {
      if (values.json) {
        print({ conflict: preview.shared, changes: preview.changes })
        return true
      }
      throw new Error('共享来源冲突，请明确传入 --replace-shared。')
    }
    if (!values.yes || (preview.shared && !values['replace-shared'])) {
      if (!stdin.isTTY || !stdout.isTTY || values.json) {
        print(values.json ? preview : '以上为预览，传入 --yes 应用本次更新。')
        return true
      }
      if (
        !/^y(es)?$/i.test(await question('确认应用以上变更到中央仓库？ [y/N] '))
      ) {
        print('已取消。')
        return true
      }
    }
    const result = await run('sync-github', {
      ...source,
      token: preview.token,
      replaceShared: preview.shared?.token,
    })
    if ('conflict' in result) throw new Error('共享来源已变化，请重新预览')
    print(values.json ? result : 'GitHub 资源已同步到中央仓库。')
    return true
  }
  return false
}
