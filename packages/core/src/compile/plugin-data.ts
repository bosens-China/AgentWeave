import { decodeBase64, readJsonFile } from '../source/source-common.js'
import type { CoreTree, TargetCompileSpec } from '../types.js'

export function warnPluginData(
  plugin: string,
  target: string,
  warnings: string[],
) {
  const message = `${plugin} → ${target}：目标未声明支持 \${PLUGIN_DATA}，已保留原占位符。请在脚本中检查 process.env.PLUGIN_DATA，缺失时改用用户缓存目录。`
  if (!warnings.includes(message)) warnings.push(message)
}

// Check only the delivered runtime configuration, after native overrides.
export function checkPluginData(
  tree: CoreTree,
  target: TargetCompileSpec,
  plugin: string,
  warnings: string[],
) {
  if (target.supportsPluginData) return
  const hooksPath =
    target.hooksPath ??
    (target.hooksFormat === 'antigravity' || target.hooksFormat === 'portable'
      ? 'hooks.json'
      : 'hooks/hooks.json')
  let manifest: Record<string, unknown> | null
  try {
    manifest = readJsonFile(tree.files, target.manifestPath)
  } catch {
    // An opaque native overlay must not turn an advisory check into a build failure.
    manifest = null
  }
  const usesPluginData = (declaration: unknown) => {
    const entries = Array.isArray(declaration) ? declaration : [declaration]
    return entries.some((entry) => {
      if (typeof entry !== 'string')
        return JSON.stringify(entry)?.includes('${PLUGIN_DATA}')
      const path = entry.replace(/^\.\//u, '')
      return (
        Object.hasOwn(tree.files, path) &&
        decodeBase64(tree.files[path]).includes('${PLUGIN_DATA}')
      )
    })
  }
  const defaultMcpPaths =
    target.mcpPath === 'mcp.json' ? ['mcp.json', '.mcp.json'] : target.mcpPath
  if (
    usesPluginData(manifest?.mcpServers ?? defaultMcpPaths) ||
    usesPluginData(manifest?.hooks ?? hooksPath)
  ) {
    warnPluginData(plugin, target.name, warnings)
  }
}
