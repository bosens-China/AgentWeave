import { stdin } from 'node:process'
import { decodeResourceFile, type CliContext } from '../cli-io.js'
import type { RemoteService } from '../remote/remote-service.js'

export async function handleOverviewCommand(
  command: string | undefined,
  args: string[],
  ctx: CliContext,
  remote?: RemoteService,
) {
  const { values, run, print, chooseCandidates } = ctx
  const overview = await run('overview')
  if (command === 'init' && values.skip) {
    const imported = await run('import', { selections: [] })
    return print(values.json ? imported : '已跳过首次导入。')
  }
  if (
    command === 'init' ||
    (!command &&
      !overview.initialized &&
      (values.yes || (stdin.isTTY && !values.json)))
  ) {
    const { candidates, warnings } = await run('scan')
    if (!values.json) warnings.forEach((warning) => print(`提示  ${warning}`))
    const selections = await chooseCandidates(candidates, 'local')
    const imported = await run('import', { selections })
    return print(
      values.json
        ? imported
        : `首次设置完成，已确认 ${selections.length} 项资源。`,
    )
  }
  if (command === 'list') {
    const kindFilter = args[0]
    if (
      kindFilter &&
      !['skill', 'mcp', 'instructions', 'plugin'].includes(kindFilter)
    ) {
      throw new Error(
        `未知的资源类型：${kindFilter}（可选：skill、mcp、instructions、plugin）。`,
      )
    }
    const rows = overview.resources
      .filter((item) => !kindFilter || item.kind === kindFilter)
      .map(({ kind, id, name, tags }) => ({
        kind,
        id,
        name,
        tags,
      }))
    return print(
      values.json
        ? rows
        : rows.map(
            ({ kind, id, name, tags }) =>
              `${kind}:${id}  ${name}${tags?.length ? `  [${tags.join(', ')}]` : ''}`,
          ),
    )
  }
  if (command === 'show') {
    const key = args[0]
    if (!key) throw new Error('请提供资源标识（如 skill:review）。')
    const { resource, revision } = await run('read-resource', { key })
    if (values.file) {
      if (!resource.files || !Object.hasOwn(resource.files, values.file))
        throw new Error(`资源 ${key} 不包含文件 ${values.file}。`)
      const decoded = decodeResourceFile(resource.files[values.file])
      if (values.json)
        return print({
          path: values.file,
          binary: decoded === null,
          content: decoded,
        })
      return print(decoded ?? '此文件为二进制内容，无法以文本查看。')
    }
    if (values.json) return print({ ...resource, revision })
    const lines = [`${resource.kind}:${resource.id}  ${resource.name}`]
    if (resource.tags?.length) lines.push(`标签  ${resource.tags.join('、')}`)
    if (resource.format) lines.push(`格式  ${resource.format}`)
    if (resource.components?.length) {
      for (const component of resource.components)
        lines.push(
          `组件  ${resource.kind}:${resource.id}/${component.kind}:${component.id}  ${component.name}`,
        )
    }
    if (resource.files) {
      for (const filePath of Object.keys(resource.files).sort())
        lines.push(`文件  ${filePath}`)
    }
    if (resource.text !== undefined) lines.push('', resource.text)
    if (resource.config !== undefined)
      lines.push('', JSON.stringify(resource.config, null, 2))
    return print(lines)
  }
  if (command === 'targets') {
    const pluginLabel = (support?: 'full' | 'partial' | 'none') =>
      support === 'full'
        ? '原生插件'
        : support === 'partial'
          ? '部分插件'
          : '拆包复用'
    if (args[0]) {
      const target = overview.targets.find(({ id }) => id === args[0])
      if (!target) throw new Error(`未知 Agent ${args[0]}。`)
      return print(
        values.json
          ? target
          : [
              `${target.name}  ${pluginLabel(target.pluginSupport)}  ${(target.deliveryKinds ?? target.kinds).join('、')}（可分发）`,
              ...(target.mcpTransports
                ? [
                    `MCP（中央基准 ${overview.mcpProtocolBaseline}）  ${target.mcpTransports.join('、')}`,
                  ]
                : []),
              ...(target.instructionsPaths ?? []),
            ],
      )
    }
    return print(
      values.json
        ? overview.targets
        : overview.targets.map(
            ({ id, name, detected, pluginSupport, kinds, deliveryKinds }) =>
              `${id}  ${name}  ${detected ? '已检测到' : '未检测到'}  ${pluginLabel(pluginSupport)}  ${(deliveryKinds ?? kinds).join('、')}`,
          ),
    )
  }

  const [local, github, syncStatus, remoteStatus] = await Promise.all([
    run('scan'),
    overview.sources.length ? run('check-github') : [],
    overview.targets.some((t) => t.detected) ? run('sync-status') : [],
    remote ? remote.status() : undefined,
  ])
  const visibleLocalCandidates = local.candidates.filter(
    (c) => !c.builtin && c.resource.kind !== 'instructions',
  )
  const visibleLocalIssues = local.issues.filter(
    (item) => !item.builtin && item.kind !== 'instructions',
  )
  const added = new Set(
    visibleLocalCandidates
      .filter(
        (c) =>
          c.status === 'new' &&
          !c.componentConflict?.length &&
          !c.bundledBy?.length,
      )
      .map((c) => c.resource.kind + ':' + c.resource.id),
  ).size
  const conflicts = new Set(
    visibleLocalCandidates
      .filter((c) => c.status === 'conflict' || c.componentConflict?.length)
      .map((c) => c.resource.kind + ':' + c.resource.id),
  ).size
  if (values.json) {
    const resources = values.raw
      ? overview.resources
      : overview.resources.map(({ files, components, ...rest }) => {
          const filePaths =
            rest.filePaths ?? (files ? Object.keys(files).sort() : undefined)
          const fileCount = rest.fileCount ?? filePaths?.length
          return {
            ...rest,
            ...(filePaths && { fileCount, filePaths }),
            ...(components && {
              components: components.map(({ files: cFiles, ...cRest }) => {
                const cPaths =
                  cRest.filePaths ??
                  (cFiles ? Object.keys(cFiles).sort() : undefined)
                const cCount = cRest.fileCount ?? cPaths?.length
                return {
                  ...cRest,
                  ...(cPaths && {
                    fileCount: cCount,
                    filePaths: cPaths,
                  }),
                }
              }),
            }),
          }
        })
    return print({
      ...overview,
      resources,
      local: {
        added,
        conflicts,
        missing: local.missing,
        issues: visibleLocalIssues,
      },
      github,
      syncStatus,
      ...(remoteStatus?.configured && { remote: remoteStatus }),
    })
  }
  print(
    `本机新增 ${added} 项，冲突 ${conflicts} 项，需处理 ${visibleLocalIssues.length} 项，已移除 ${local.missing?.length ?? 0} 项。`,
  )
  for (const item of local.missing ?? [])
    print(
      `已移除  ${item.targetId}  ${item.name}（恢复：agentweave sync ${item.targetId} ${item.kind} --resource ${item.key} --apply）`,
    )
  for (const source of github.filter((s) => s.status !== 'current'))
    print(
      `GitHub ${source.url}  ${source.status === 'update' ? '有更新' : source.error}`,
    )
  print(
    `中央仓库 ${overview.resources.length} 项资源（${overview.workspacePath}），已检测到 ${overview.targets.filter(({ detected }) => detected).length} 个 Agent。`,
  )
  if (!overview.initialized)
    print('运行 agentweave init 或 agentweave inspect 开始首次设置。')
  if (remoteStatus?.configured && remoteStatus.config) {
    print(
      `远程同步  ${remoteStatus.config.url}（${remoteStatus.config.branch}）  状态：${remoteStatus.runtime.state}  守护进程：${remoteStatus.daemon.running ? `运行中（PID ${remoteStatus.daemon.pid}）` : '未运行'}  开机自启：${remoteStatus.autostart.installed ? '已开启' : '未开启'}`,
    )
    if (
      remoteStatus.runtime.state === 'conflict' &&
      remoteStatus.runtime.conflicts?.length
    ) {
      print(
        `远程同步冲突  ${remoteStatus.runtime.conflicts.map((c) => c.key).join('、')}（运行 agentweave remote resolve 处理）`,
      )
    } else if (remoteStatus.runtime.lastError) {
      print(`远程同步提示  ${remoteStatus.runtime.lastError}`)
    }
    for (const warning of remoteStatus.runtime.lastWarnings ?? []) {
      print(`远程同步提示  ${warning}`)
    }
  }
  if (overview.resources.length && syncStatus.length) {
    const statusByTarget = new Map(
      syncStatus.map((entry) => [entry.targetId, entry]),
    )
    const detected = overview.targets.filter((target) => target.detected)
    print('\n平台同步状态')
    for (const resource of overview.resources) {
      const key = `${resource.kind}:${resource.id}`
      const synced: string[] = []
      const partial: string[] = []
      const outdated: string[] = []
      const missing: string[] = []
      const excludedTargets: string[] = []
      const protectedTargets: string[] = []
      const errors: string[] = []
      for (const target of detected) {
        if (!(target.deliveryKinds ?? target.kinds).includes(resource.kind))
          continue
        const entry = statusByTarget.get(target.id)
        const state = entry?.statuses[key]
        if (state === 'synced') synced.push(target.id)
        else if (state === 'partial') partial.push(target.id)
        else if (state === 'outdated') outdated.push(target.id)
        else if (state === 'missing') missing.push(target.id)
        else if (state === 'excluded') excludedTargets.push(target.id)
        else if (state === 'error') {
          const isProtected = entry?.protected?.some(
            (notice) => notice.key === key,
          )
          if (isProtected) {
            protectedTargets.push(target.id)
          } else {
            errors.push(target.id)
          }
        }
      }
      const parts = [
        synced.length ? `已同步:${synced.join(',')}` : '',
        partial.length ? `部分交付:${partial.join(',')}` : '',
        outdated.length ? `有差异:${outdated.join(',')}` : '',
        missing.length ? `未安装:${missing.join(',')}` : '',
        excludedTargets.length ? `策略排除:${excludedTargets.join(',')}` : '',
        protectedTargets.length ? `平台保护:${protectedTargets.join(',')}` : '',
        errors.length ? `无法分发:${errors.join(',')}` : '',
      ].filter(Boolean)
      if (parts.length) print(`  ${key}  ${parts.join('  ')}`)
    }
  }
}
