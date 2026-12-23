import type { Resource, SyncChange } from '@agentweave/protocol'
import {
  codexAgentManagedHeader,
  isCodexAgentManagedByPlugin,
  parseCodexAgentOwner,
} from '@agentweave/protocol/node'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  fingerprint,
  keyOf,
  optional,
  pathState,
  validFilePath,
} from '../files.js'
import type { FileOperation, NativeTarget, Tree } from '../types.js'

const CODEX_AGENTS_PREFIX = 'codex-agents/'

export function splitCodexAgentFiles(payload: Tree): {
  pluginPayload: Tree
  agentFiles: Record<string, string>
} {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const agentFiles: Record<string, string> = {}

  for (const [path, content] of Object.entries(payload.files)) {
    if (path.startsWith(CODEX_AGENTS_PREFIX)) {
      const rel = path.slice(CODEX_AGENTS_PREFIX.length)
      if (!rel.includes('/') && rel.endsWith('.toml') && validFilePath(rel)) {
        agentFiles[rel] = Buffer.from(content, 'base64').toString('utf8')
      }
      continue
    }
    files[path] = content
    if (payload.modes && Object.hasOwn(payload.modes, path)) {
      modes[path] = payload.modes[path]
    }
  }

  return {
    pluginPayload: Object.keys(modes).length ? { files, modes } : { files },
    agentFiles,
  }
}

export function stripCodexAgentPaths(payload: Tree): Tree {
  return splitCodexAgentFiles(payload).pluginPayload
}

export type CodexAgentFile = {
  fileName: string
  text: string
  base64: string
}

export async function readCodexAgentsDir(
  codexRoot: string,
): Promise<CodexAgentFile[]> {
  const agentsDir = join(codexRoot, 'agents')
  const dirInfo = await optional(lstat, agentsDir)
  if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return []
  const entries = await optional(
    (dir) => readdir(dir, { withFileTypes: true }),
    agentsDir,
  )
  const result: CodexAgentFile[] = []
  for (const entry of (entries ?? []).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.name.endsWith('.toml') || !validFilePath(entry.name)) continue
    const filePath = join(agentsDir, entry.name)
    const info = await optional(lstat, filePath)
    if (!info || info.isSymbolicLink() || !info.isFile()) continue
    const raw = await optional((p) => readFile(p), filePath)
    if (!raw) continue
    result.push({
      fileName: entry.name,
      text: raw.toString('utf8'),
      base64: raw.toString('base64'),
    })
  }
  return result
}

export function attachManagedCodexAgents(
  resource: Resource,
  agentFiles: ReadonlyArray<CodexAgentFile>,
): Resource {
  if (!agentFiles.length || !resource.files) return resource
  const matched = agentFiles.filter(({ text }) =>
    isCodexAgentManagedByPlugin(text, resource.id),
  )
  if (!matched.length) return resource
  const files = { ...resource.files }
  for (const { fileName, base64 } of matched) {
    const rel = `${CODEX_AGENTS_PREFIX}${fileName}`
    if (!Object.hasOwn(files, rel)) {
      files[rel] = base64
    }
  }
  return { ...resource, files }
}

function ensureManagedCodexAgentContent(pluginId: string, raw: string): string {
  const normalized = raw.replace(/^\uFEFF/u, '')
  if (isCodexAgentManagedByPlugin(normalized, pluginId)) return normalized
  const header = codexAgentManagedHeader(pluginId)
  if (parseCodexAgentOwner(normalized) !== null) {
    const rest = normalized.replace(/^[^\r\n]*(?:\r?\n)?/u, '')
    return `${header}\n${rest}`
  }
  return `${header}\n${normalized}`
}

export async function planCodexAgents({
  target,
  requestedPlugins,
  packaged,
  protectedPlugins,
  skipped,
  codexAgents,
  changes,
  operations,
  warnings,
}: {
  target: NativeTarget
  requestedPlugins: Resource[]
  packaged: Set<string>
  protectedPlugins: Set<string>
  skipped: Record<string, string>
  codexAgents: Record<string, Record<string, string>>
  changes: SyncChange[]
  operations: FileOperation[]
  warnings: string[]
}): Promise<void> {
  if (target.plugin?.kind !== 'codex') return

  const agentsDir = join(target.plugin.root, 'agents')
  const dirInfo = await optional(lstat, agentsDir)
  if (dirInfo && (dirInfo.isSymbolicLink() || !dirInfo.isDirectory())) {
    warnings.push(
      `Codex 子智能体目录 ${agentsDir} 不是普通目录或为符号链接，跳过受管子智能体同步`,
    )
    return
  }

  const activePluginAgents = new Map<
    string,
    { pluginId: string; pluginName: string; files: Map<string, string> }
  >()
  for (const plugin of requestedPlugins) {
    if (
      protectedPlugins.has(plugin.id) ||
      skipped[keyOf(plugin)] ||
      !packaged.has(plugin.id)
    ) {
      continue
    }
    const rawFiles = codexAgents[plugin.id] ?? {}
    const files = new Map<string, string>()
    for (const [fileName, text] of Object.entries(rawFiles).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      files.set(fileName, ensureManagedCodexAgentContent(plugin.id, text))
    }
    activePluginAgents.set(plugin.id.toLowerCase(), {
      pluginId: plugin.id,
      pluginName: plugin.name,
      files,
    })
  }

  const deletedPlugins = new Set<string>()
  for (const change of changes) {
    if (
      change.kind === 'plugin' &&
      change.action === 'delete' &&
      change.key.startsWith('plugin:') &&
      !change.key.includes('/')
    ) {
      deletedPlugins.add(change.key.slice('plugin:'.length).toLowerCase())
    }
  }

  if (!activePluginAgents.size && !deletedPlugins.size) return

  const writtenPaths = new Set<string>()

  for (const { pluginId, pluginName, files } of activePluginAgents.values()) {
    for (const [fileName, content] of files) {
      const filePath = join(agentsDir, fileName)
      const foldedPath = filePath.toLowerCase()
      if (writtenPaths.has(foldedPath)) {
        warnings.push(
          `${pluginName} 的 Codex 子智能体 ${fileName} 与同批其他插件重名，跳过写入：${filePath}`,
        )
        continue
      }
      const info = await optional(lstat, filePath)
      if (info) {
        if (info.isSymbolicLink() || !info.isFile()) {
          warnings.push(
            `${pluginName} 的 Codex 子智能体 ${fileName} 目标路径不是普通文件，跳过写入：${filePath}`,
          )
          continue
        }
        const existingRaw = await readFile(filePath, 'utf8')
        if (!isCodexAgentManagedByPlugin(existingRaw, pluginId)) {
          const owner = parseCodexAgentOwner(existingRaw)
          warnings.push(
            owner
              ? `${pluginName} 的 Codex 子智能体 ${fileName} 与插件「${owner}」冲突，保留现有文件：${filePath}`
              : `${pluginName} 的 Codex 子智能体 ${fileName} 与用户自建文件冲突，保留用户文件：${filePath}`,
          )
          continue
        }
        writtenPaths.add(foldedPath)
        if (existingRaw === content) continue
        operations.push({
          path: filePath,
          expected: await pathState(filePath),
          text: content,
          mode: 0o644,
          beforeFingerprint: fingerprint(existingRaw),
        })
        changes.push({
          action: 'overwrite',
          kind: 'plugin',
          key: `plugin:${pluginId}/agent:${fileName}`,
          name: `${pluginName} 子智能体 (${fileName})`,
          path: filePath,
          contentHash: fingerprint([existingRaw, content]),
        })
      } else {
        writtenPaths.add(foldedPath)
        operations.push({
          path: filePath,
          expected: null,
          text: content,
          mode: 0o644,
        })
        changes.push({
          action: 'add',
          kind: 'plugin',
          key: `plugin:${pluginId}/agent:${fileName}`,
          name: `${pluginName} 子智能体 (${fileName})`,
          path: filePath,
          contentHash: fingerprint([null, content]),
        })
      }
    }
  }

  const entries = await optional(
    (dir) => readdir(dir, { withFileTypes: true }),
    agentsDir,
  )
  for (const entry of (entries ?? []).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.name.endsWith('.toml')) continue
    const filePath = join(agentsDir, entry.name)
    if (writtenPaths.has(filePath.toLowerCase())) continue
    const info = await optional(lstat, filePath)
    if (!info || info.isSymbolicLink() || !info.isFile()) continue
    const existingRaw = await optional((p) => readFile(p, 'utf8'), filePath)
    if (existingRaw === null) continue
    const owner = parseCodexAgentOwner(existingRaw)
    if (!owner) continue
    const ownerKey = owner.toLowerCase()
    if (!deletedPlugins.has(ownerKey) && !activePluginAgents.has(ownerKey)) {
      continue
    }
    operations.push({
      path: filePath,
      expected: await pathState(filePath),
      beforeFingerprint: fingerprint(existingRaw),
    })
    changes.push({
      action: 'delete',
      kind: 'plugin',
      key: `plugin:${owner}/agent:${entry.name}`,
      name: `${owner} 子智能体 (${entry.name})`,
      path: filePath,
      contentHash: fingerprint([existingRaw, null]),
    })
  }
}
