import { resolveCandidateById } from '../central/resource.js'
import type { CliContext } from '../cli-io.js'
import { handleGithubCommands } from './github.js'

export async function handleResourceCommands(
  command: string,
  args: string[],
  ctx: CliContext,
): Promise<boolean> {
  const { values, run, print, confirm } = ctx
  if (command === 'import') {
    const replacements = new Set(values.replace || [])
    const selections = [...new Set([...args, ...replacements])].map((id) => ({
      id,
      replace: replacements.has(id),
    }))
    if (!selections.length)
      throw new Error('请从 agentweave inspect 选择至少一项。')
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
