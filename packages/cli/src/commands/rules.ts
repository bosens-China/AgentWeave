import { readFile } from 'node:fs/promises'
import { utf8Text } from '../central/validation.js'
import type { CliContext } from '../cli-io.js'
import { handleSyncCommand } from './sync.js'

async function upsertCentralRules(
  ctx: CliContext,
  text: string,
  sourceTag?: string,
) {
  const { run } = ctx
  const overview = await run('overview', { checkDrift: false })
  const existing =
    overview.resources.find(
      (item) => item.kind === 'instructions' && item.id === 'agents',
    ) ?? overview.resources.find((item) => item.kind === 'instructions')

  if (existing) {
    const key = `${existing.kind}:${existing.id}`
    const nextTags = sourceTag ? [sourceTag] : existing.tags
    const saved = await run('save-resource', {
      resource: {
        ...existing,
        text,
        ...(nextTags?.length ? { tags: nextTags } : {}),
      },
      replace: true,
      revision: overview.resourceRevisions[key],
    })
    return { resource: saved, overwritten: true }
  }
  const created = await run('create-resource', {
    kind: 'instructions',
    id: 'agents',
    text,
    ...(sourceTag ? { tags: [sourceTag] } : {}),
  })
  return { resource: created, overwritten: false }
}

function collectTargetIds(positionalArgs: string[], flagTargets?: string[]) {
  return [
    ...new Set([...positionalArgs, ...(flagTargets ?? [])].filter(Boolean)),
  ]
}

export async function handleRulesCommand(args: string[], ctx: CliContext) {
  const { values, run, print, confirm } = ctx
  const [sub, ...rest] = args
  const target = rest[0]

  if (!sub || sub === 'show') {
    const overview = await run('overview', { checkDrift: false })
    const existing =
      overview.resources.find(
        (item) => item.kind === 'instructions' && item.id === 'agents',
      ) ?? overview.resources.find((item) => item.kind === 'instructions')
    if (values.json) {
      return print(
        existing
          ? {
              exists: true,
              key: `${existing.kind}:${existing.id}`,
              revision:
                overview.resourceRevisions[`${existing.kind}:${existing.id}`],
              text: existing.text ?? '',
              workspacePath: overview.workspacePath,
            }
          : {
              exists: false,
              key: 'instructions:agents',
              text: '',
              workspacePath: overview.workspacePath,
            },
      )
    }
    return print(existing?.text ?? '中央仓库尚未保存全局规则。')
  }

  if (sub === 'set') {
    let text: string | undefined
    if (values.file) {
      text = utf8Text(await readFile(values.file))
    } else if (values.text !== undefined) {
      text = values.text
    } else if (target !== undefined) {
      text = target
    }
    if (text === undefined) {
      throw new Error(
        '请提供规则内容：agentweave rules set --file FILE 或 --text TEXT',
      )
    }
    const { resource: saved } = await upsertCentralRules(ctx, text)
    return print(values.json ? saved : '已保存全局规则到中央仓库。')
  }

  if (sub === 'import') {
    if (!target) {
      throw new Error(
        '请指定来源平台 ID（如 codex、cursor、claude、antigravity、pi）：agentweave rules import <AGENT> [--save]',
      )
    }
    const result = await run('read-target-instructions', { targetId: target })
    if (!result.content && !result.rawContent) {
      if (values.json) return print({ ...result, saved: false })
      return print(`${target} 当前没有全局规则内容。`)
    }
    if (values.save) {
      const { resource: saved, overwritten } = await upsertCentralRules(
        ctx,
        result.content,
        target,
      )
      return print(
        values.json
          ? { ...result, saved: true, overwritten, resource: saved }
          : `已从 ${target} 导入全局规则并保存到中央仓库${overwritten ? '（已更新既有规则）' : ''}。`,
      )
    }
    return print(values.json ? { ...result, saved: false } : result.content)
  }

  if (sub === 'sync') {
    const targetIds = collectTargetIds(rest, values.target)
    const syncCtx: CliContext =
      targetIds.length > 0
        ? { ...ctx, values: { ...values, target: targetIds } }
        : !values.all
          ? { ...ctx, values: { ...values, all: true } }
          : ctx
    return handleSyncCommand(['instructions'], syncCtx)
  }

  if (sub === 'inspect') {
    const targetIds = collectTargetIds(rest, values.target)
    const result = await run('inspect-target-instructions', {
      ...(targetIds.length && { targetIds }),
    })
    const extraRuleFiles = result.extraRuleFiles ?? []
    const pluginRuleFiles = result.pluginRuleFiles ?? []
    if (values.json) {
      if (values.raw) return print(result)
      return print({
        files: result.files.map(
          ({ rawContent, personalContent: _p, pluginBlocks, ...rest }) => ({
            ...rest,
            lineCount:
              rest.lineCount ??
              (rest.exists && rawContent
                ? rawContent.split(/\r?\n/u).length
                : 0),
            byteLength:
              rest.byteLength ??
              (rest.exists ? Buffer.byteLength(rawContent, 'utf8') : 0),
            pluginBlocks: pluginBlocks.map(
              ({ content: _c, ...blockRest }) => blockRest,
            ),
          }),
        ),
        extraRuleFiles: extraRuleFiles.map(({ rawContent: _r, ...item }) => ({
          ...item,
        })),
        pluginRuleFiles: pluginRuleFiles.map(({ rawContent: _r, ...item }) => ({
          ...item,
        })),
      })
    }
    if (
      !result.files.length &&
      !extraRuleFiles.length &&
      !pluginRuleFiles.length
    ) {
      return print('未检测到支持全局规则的平台。')
    }
    const statusLabel = {
      installed: '生效中',
      disabled: '插件已停用',
      orphaned: '已卸载·残留',
      unverified: '入口未核验',
    } as const
    const lines: string[] = []
    for (const file of result.files) {
      const lineCount =
        file.lineCount ??
        (file.exists && file.rawContent
          ? file.rawContent.split(/\r?\n/u).length
          : 0)
      const byteLength =
        file.byteLength ??
        (file.exists ? Buffer.byteLength(file.rawContent, 'utf8') : 0)
      const state = file.exists
        ? `${lineCount} 行 · ${byteLength} B${file.isOverride ? ' · override' : ''}`
        : '尚未创建'
      lines.push(
        `${file.targetName} (${file.targetId})  ${file.path}  [${state}]`,
      )
      if (file.error) {
        lines.push(`  错误  ${file.error}`)
      }
      if (file.managed) {
        lines.push('  区块  <!-- agentweave:start/end -->  [个人全局规则]')
      }
      for (const block of file.pluginBlocks) {
        lines.push(
          `  区块  <!-- ${block.blockId}:start/end -->  [${statusLabel[block.status]} · L${block.startLine}-L${block.endLine}]`,
        )
      }
      if (values.raw && file.exists) {
        lines.push('  --- 原文开始 ---')
        lines.push(file.rawContent.replace(/\r?\n$/u, ''))
        lines.push('  --- 原文结束 ---')
      }
    }
    if (extraRuleFiles.length) {
      if (lines.length) lines.push('')
      lines.push('额外常驻规则（未受 AgentWeave 托管）：')
      for (const extra of extraRuleFiles) {
        const kindLabel = extra.kind === 'override' ? 'override' : 'alwaysApply'
        lines.push(
          `${extra.targetName} (${extra.targetId})  ${extra.path}  [${kindLabel} · ${extra.lineCount} 行 · ${extra.byteLength} B]`,
        )
        if (extra.description) lines.push(`  说明  ${extra.description}`)
        if (extra.error) lines.push(`  错误  ${extra.error}`)
        if (values.raw && extra.rawContent) {
          lines.push('  --- 原文开始 ---')
          lines.push(extra.rawContent.replace(/\r?\n$/u, ''))
          lines.push('  --- 原文结束 ---')
        }
      }
    }
    if (pluginRuleFiles.length) {
      if (lines.length) lines.push('')
      lines.push('插件独立规则文件：')
      for (const rule of pluginRuleFiles) {
        const modeLabel = rule.alwaysApply
          ? '常驻'
          : rule.trigger
            ? `条件(${rule.trigger})`
            : rule.globs
              ? `条件(${rule.globs})`
              : '条件'
        lines.push(
          `${rule.targetName} (${rule.targetId})  ${rule.pluginName}/${rule.relativePath}  [${statusLabel[rule.status]} · ${modeLabel} · ${rule.lineCount} 行 · ${rule.byteLength} B]`,
        )
        lines.push(`  路径  ${rule.path}`)
        if (rule.description) lines.push(`  说明  ${rule.description}`)
        if (rule.error) lines.push(`  错误  ${rule.error}`)
        if (values.raw && rule.rawContent) {
          lines.push('  --- 原文开始 ---')
          lines.push(rule.rawContent.replace(/\r?\n$/u, ''))
          lines.push('  --- 原文结束 ---')
        }
      }
    }
    return print(lines.join('\n'))
  }

  if (sub === 'clean') {
    const targetIds = collectTargetIds(rest, values.target)
    const pluginFilters = new Set(
      (values.plugin ?? [])
        .flatMap((item) => item.split(/[,，]/u))
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    )
    const inspected = await run('inspect-target-instructions', {
      ...(targetIds.length && { targetIds }),
    })
    const matched = inspected.files.flatMap((file) =>
      file.pluginBlocks
        .filter((block) =>
          pluginFilters.size > 0
            ? pluginFilters.has(block.pluginName.toLowerCase()) ||
              pluginFilters.has(block.blockId.toLowerCase())
            : block.status === 'orphaned',
        )
        .map((block) => ({
          targetId: file.targetId,
          targetName: file.targetName,
          path: file.path,
          blockId: block.blockId,
          pluginName: block.pluginName,
          status: block.status,
          startLine: block.startLine,
          endLine: block.endLine,
        })),
    )
    const items = matched.map(({ targetId, path, blockId }) => ({
      targetId,
      path,
      blockId,
    }))
    if (!items.length) {
      return print(
        values.json
          ? { items: [], previews: [], cleaned: [] }
          : pluginFilters.size > 0
            ? '未找到匹配指定插件的规则区块。'
            : '未发现已卸载插件的残留规则区块。',
      )
    }

    const preview = await run('preview-clean-instruction-blocks', { items })
    const lineRangeMap = new Map(
      matched.map((item) => [
        `${item.targetId}\0${item.path}\0${item.blockId}`,
        `L${item.startLine}-L${item.endLine}`,
      ]),
    )
    const formatPreviewLine = (file: (typeof preview.previews)[number]) => {
      const blocks = file.blockIds
        .map((id) => {
          const range = lineRangeMap.get(
            `${file.targetId}\0${file.path}\0${id}`,
          )
          return range ? `${id} (${range})` : id
        })
        .join('、')
      return `  ${file.targetName} (${file.targetId})  ${file.path}  移除：${blocks}${file.willDeleteFile ? '（清空后将删除空文件）' : ''}`
    }

    if (!values.apply) {
      if (values.json) return print({ items, ...preview })
      const lines = [
        pluginFilters.size > 0
          ? `发现 ${items.length} 处匹配的插件规则区块（预览模式，传入 --apply --yes 执行清理）：`
          : `发现 ${items.length} 处已卸载插件残留规则区块（预览模式，传入 --apply --yes 执行清理）：`,
        ...preview.previews.map(formatPreviewLine),
      ]
      return print(lines.join('\n'))
    }

    const activeCount = matched.filter((b) => b.status === 'installed').length
    const confirmPrompt =
      activeCount > 0
        ? `即将清理 ${items.length} 处插件规则区块（其中 ${activeCount} 处对应仍在生效的插件），确认继续？`
        : `即将清理 ${items.length} 处插件规则区块，确认继续？`
    if (!(await confirm(confirmPrompt))) {
      return print('已取消清理。')
    }

    const applied = await run('apply-clean-instruction-blocks', { items })
    if (values.json) return print({ items, ...applied })
    const cleanedCount = applied.cleaned.reduce(
      (sum, file) => sum + file.blockIds.length,
      0,
    )
    const lines = [
      pluginFilters.size > 0
        ? `已清理 ${cleanedCount} 处插件规则区块：`
        : `已清理 ${cleanedCount} 处残留规则区块：`,
    ]
    for (const file of applied.cleaned) {
      lines.push(
        `  ✓ ${file.targetName} (${file.targetId})  ${file.path}  已移除：${file.blockIds.join('、')}${file.willDeleteFile ? '（已删除空文件）' : ''}`,
      )
    }
    return print(lines.join('\n'))
  }

  throw new Error(
    '未知的 rules 子命令，可选：show、set、import、sync、inspect、clean。',
  )
}
