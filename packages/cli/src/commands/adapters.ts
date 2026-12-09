import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isValidNpmAdapterPackageName } from '../adapters/npm-adapters.js'
import type { CliContext } from '../cli-io.js'

const pluginLabels = {
  full: '完整插件',
  partial: '部分插件（其余拆包）',
  none: '拆包分发',
} as const

export async function handleAdapterCommand(args: string[], ctx: CliContext) {
  const { values, run, print } = ctx
  const [sub, target] = args
  if (!sub || sub === 'list') {
    const adapters = await run('list-adapters')
    if (values.json) return print(adapters)
    const overview = await run('overview', { checkDrift: false })
    const diagnostics = overview.adapterDiagnostics ?? []
    const lines: string[] = []
    if (!adapters.length) {
      lines.push('当前未配置外部平台适配器。')
    } else {
      for (const item of adapters) {
        const instructionsLabel = Array.isArray(item.instructions)
          ? item.instructions.join(',')
          : item.instructions
        lines.push(
          `${item.id}  ${item.name}  plugin=${pluginLabels[item.pluginSupport ?? 'none']}  root=${item.root}${item.npmPackage ? `  npm=${item.npmPackage}@${item.npmVersion ?? 'latest'}` : ''}${item.usesSharedSkills ? '  shared=~/.agents/skills' : ''}${item.mcp ? `  mcp=${item.mcp.path}` : ''}${instructionsLabel ? `  instructions=${instructionsLabel}` : ''}`,
        )
      }
    }
    for (const diag of diagnostics) {
      lines.push(`错误  ${diag.source}  ${diag.error}`)
    }
    return print(lines)
  }
  if (sub === 'search') {
    const { items } = await run('search-npm-adapters', {
      query: target ?? '',
    })
    if (values.json) return print(items)
    if (!items.length)
      return print(
        '未在 npm 找到匹配的 @agentweave/adapter-* 或 agentweave-adapter-* 插件包。',
      )
    return print(
      items.map((item) => {
        const tag =
          item.source === 'official' || item.name.startsWith('@agentweave/')
            ? '[内置]'
            : '[外部]'
        return `${tag}  ${item.name}@${item.version}${item.installed ? '  [已安装]' : ''}${item.description ? `  ${item.description}` : ''}`
      }),
    )
  }
  if (sub === 'add') {
    const source = values.file ?? values.from ?? target
    if (!source)
      throw new Error(
        '请提供 npm 插件包名（@agentweave/adapter-* / agentweave-adapter-*）或本地 TS 插件路径：agentweave adapter add <npm-pkg|dir|file.ts>',
      )
    const existsLocally = await stat(resolve(source))
      .then(() => true)
      .catch(() => false)
    const saved =
      !existsLocally && isValidNpmAdapterPackageName(source)
        ? await run('install-npm-adapter', { packageName: source })
        : await run('install-adapter', { from: resolve(source) })
    return print(
      values.json
        ? saved
        : `已接入外部平台适配器 ${saved.name}（${saved.id}，${pluginLabels[saved.pluginSupport ?? 'none']}）。`,
    )
  }
  if (sub === 'remove') {
    if (!target)
      throw new Error(
        '请指定要移除的外部平台 ID：agentweave adapter remove <id>',
      )
    const result = await run('delete-adapter', { id: target })
    return print(values.json ? result : `已移除外部平台适配器 ${target}。`)
  }
  throw new Error('未知的 adapter 子命令，可选：list、search、add、remove。')
}
