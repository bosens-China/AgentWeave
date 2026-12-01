import type { Resource } from '@agentweave/protocol'
import { join } from 'node:path'
import { errorMessage } from '../errors.js'
import { pluginFromFiles } from '../central/plugin.js'
import { checkName, fingerprint, keyOf, pathState } from './files.js'
import { relocateServer, runtimeTree } from './plugin-runtime.js'
import { encodeServer } from './mcp-format.js'
import { planPiPlugins } from './pi-plugins.js'
import { executable, nativeName } from './plugin-install.js'
import type { readPlugins } from './plugins.js'
import type {
  NativePluginKind,
  NativeTarget,
  PluginEntry,
  PluginOperation,
  SectionPlan,
  Tree,
} from './types.js'

const managedReason = {
  builtin: '是平台内置插件，本次保留',
  'unverified-bundle': '的随附清单无法核实，本次保留',
  account: '由 Claude 账号同步，请在 Claude Code 中管理',
} as const

const base64 = (text: string) => Buffer.from(text).toString('base64')
const jsonFile = (value: unknown) =>
  base64(`${JSON.stringify(value, null, 2)}\n`)
const manifestPath = {
  codex: 'plugin.json',
  copilot: 'plugin.json',
  claude: '.claude-plugin/plugin.json',
  cursor: '.cursor-plugin/plugin.json',
  antigravity: '.antigravity-plugin/plugin.json',
}

function packagePayload(resource: Resource): Tree {
  return { files: resource.files ?? {}, modes: resource.modes ?? {} }
}

function readPackageDescription(resource: Resource) {
  const format = resource.format
  const path =
    format && format !== 'pi' && format !== 'portable'
      ? manifestPath[format]
      : 'plugin.json'
  const manifest = resource.files?.[path]
  if (!manifest) return resource.name
  try {
    const { description } = JSON.parse(
      Buffer.from(manifest, 'base64').toString(),
    )
    return typeof description === 'string' && description.trim()
      ? description
      : resource.name
  } catch {
    return resource.name
  }
}

export function convertPlugin(
  resource: Resource,
  target: Pick<NativeTarget, 'id' | 'name'> & {
    plugin?: { kind: NativePluginKind }
  },
  warnings: string[],
): Tree {
  if (!target.plugin || target.plugin.kind === 'pi')
    throw new Error(`${target.name} 不支持此插件格式`)
  const format = target.plugin.kind
  if (
    resource.format === format ||
    ((format === 'codex' || format === 'copilot') &&
      resource.format === 'portable')
  ) {
    if (
      !resource.files ||
      !pluginFromFiles(resource.files, resource.modes, format)
    )
      throw new Error('原始插件清单无效')
    const missing = (resource.components ?? []).some((item) => {
      try {
        relocateServer(resource, item, 'plugin-root')
        return false
      } catch (error) {
        warnings.push(
          resource.name + ' / ' + item.name + '：' + errorMessage(error),
        )
        return true
      }
    })
    if (resource.unsupported?.includes('hooks'))
      warnings.push(
        `${resource.name} 含有原生 hooks，启用后会由 ${target.name} 执行`,
      )
    if (!missing) return packagePayload(resource)
  }
  const files: Tree['files'] = {}
  const modes: Record<string, number> = {}
  const servers: [string, Record<string, unknown>][] = []
  const unsupported = new Set(resource.unsupported ?? [])
  for (const item of resource.components ?? []) {
    if (
      item.kind === 'skill' &&
      item.files &&
      Object.hasOwn(item.files, 'SKILL.md')
    ) {
      const prefix = `skills/${checkName(item.id)}/`
      for (const [path, data] of Object.entries(item.files))
        files[`${prefix}${path}`] = data
      for (const [path, mode] of Object.entries(item.modes ?? {}))
        modes[`${prefix}${path}`] = mode
    } else if (item.kind === 'mcp') {
      try {
        const variant = ['claude', 'antigravity'].includes(format)
          ? format
          : 'standard'
        const portable = format === 'codex' || format === 'copilot'
        const rootVariable =
          format === 'claude'
            ? '${CLAUDE_PLUGIN_ROOT}'
            : portable
              ? '${PLUGIN_ROOT}'
              : undefined
        const resolved = relocateServer(
          resource,
          item,
          rootVariable && rootVariable + '/.agentweave-runtime',
        )
        const config = encodeServer(
          resolved,
          { ...target, mcp: { variant } },
          {},
          warnings,
        )
        if (portable) {
          if (item.config?.type === 'sse')
            throw new Error('便携插件格式无法表达 SSE')
          config.type = item.config?.url ? 'streamable-http' : 'stdio'
        }
        if (resolved !== item) {
          for (const [path, data] of Object.entries(
            runtimeTree(resource).files,
          ))
            files['.agentweave-runtime/' + path] = data
          for (const [path, mode] of Object.entries(resource.modes ?? {}))
            modes['.agentweave-runtime/' + path] = mode
        }
        servers.push([checkName(item.id), config])
      } catch (error) {
        warnings.push(
          `${resource.name} / MCP ${item.name} → ${target.name}：${errorMessage(error)}`,
        )
      }
    } else {
      unsupported.add(item.kind === 'instructions' ? 'AGENTS.md' : item.kind)
    }
  }
  if (unsupported.size)
    warnings.push(
      `${resource.name} → ${target.name}：无法随插件转换 ${[...unsupported].join('、')}`,
    )
  if (!Object.keys(files).length && !servers.length)
    throw new Error('插件中没有目标可用的组件')
  const manifest: {
    name: string
    version: string
    description: string
    $schema?: string
  } = {
    name: checkName(resource.id),
    version: '1.0.0',
    description: readPackageDescription(resource),
  }
  if (format === 'codex' || format === 'copilot')
    manifest.$schema =
      'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
  if (servers.length) {
    const config: { mcpServers: Record<string, unknown>; $schema?: string } = {
      mcpServers: Object.fromEntries(servers),
    }
    if (format === 'codex' || format === 'copilot')
      config.$schema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
    files[
      format === 'codex' || format === 'copilot' ? 'mcp.json' : '.mcp.json'
    ] = jsonFile(config)
  }
  files[manifestPath[format]] = jsonFile(manifest)
  return { files, modes }
}

export async function planPlugins(
  target: NativeTarget,
  snapshot: Awaited<ReturnType<typeof readPlugins>>,
  desired: Map<string, Resource>,
  selective: boolean,
  warnings: string[],
): Promise<SectionPlan> {
  if (!target.plugin) throw new Error(`${target.name} 不支持完整插件`)
  const { kind, root } = target.plugin
  if (snapshot.kind === 'pi')
    return planPiPlugins(target, snapshot, desired, selective, warnings)
  const native = kind === 'codex' || kind === 'claude' || kind === 'copilot'
  const changes: SectionPlan['changes'] = []
  const operations: SectionPlan['operations'] = []
  const pluginOperations: PluginOperation[] = []
  const skipped: Record<string, string> = {}
  const aligned: NonNullable<SectionPlan['aligned']> = []
  const provided: NonNullable<SectionPlan['provided']> = []
  const notices = snapshot.unreadableProtected.filter(
    (n) => !selective || desired.has(n.name),
  )
  const installed = new Map<string, PluginEntry[]>()
  for (const entry of snapshot.entries) {
    if (entry.managedBy && (!selective || desired.has(entry.resource.id))) {
      notices.push({
        reason: 'protected',
        management: entry.managedBy,
        key: keyOf(entry.resource),
        kind: 'plugin',
        name: entry.resource.name,
        path: entry.path,
      })
    }
    const id = entry.resource.id.toLowerCase()
    installed.set(id, [...(installed.get(id) ?? []), entry])
  }
  const desiredNames = new Set()
  for (const resource of desired.values()) {
    const id = checkName(resource.id).toLowerCase()
    if (desiredNames.has(id))
      throw new Error(`中央仓库中存在大小写冲突的插件：${id}`)
    desiredNames.add(id)
    const entries = installed.get(id) ?? []
    if (entries.length > 1 || snapshot.unavailable.has(id)) {
      const reason = `${target.name} 的插件 ${resource.id} 存在多份安装或无法读取原版本，本次保留`
      warnings.push(reason)
      skipped[keyOf(resource)] = reason
      continue
    }
    try {
      const current = entries[0]
      if (current?.managedBy) {
        const reason = `${resource.name} ${managedReason[current.managedBy]}`
        warnings.push(reason)
        skipped[keyOf(resource)] = reason
        continue
      }
      const payload = convertPlugin(resource, target, warnings)
      const beforeFingerprint = fingerprint(
        current ? packagePayload(current.resource) : null,
      )
      const delivered = pluginFromFiles(payload.files, payload.modes, kind)
      const components = delivered?.components ?? []
      if (current && beforeFingerprint === fingerprint(payload)) {
        aligned.push({
          id: resource.id,
          path: current.path,
          local: beforeFingerprint,
        })
        continue
      }
      const path =
        current?.path ??
        (native ? join(root, 'plugins') : join(root, resource.id))
      if (!native && !current && (await pathState(path)))
        throw new Error(`目标已有无法识别的内容：${path}`)
      const change: SectionPlan['changes'][number] = {
        ...(current && { beforeHash: beforeFingerprint }),
        afterHash: fingerprint(payload),
        contentHash: fingerprint([
          current?.nativeId,
          current?.enabled,
          beforeFingerprint,
          payload,
        ]),
        action: current ? 'overwrite' : 'add',
        key: keyOf(resource),
        name: resource.name,
        kind: 'plugin',
        path,
      }
      if (native) {
        nativeName(resource.id)
        if (current?.enabled === false)
          warnings.push(`${resource.name} 当前已停用，覆盖安装后会启用`)
        pluginOperations.push({
          id: resource.id,
          payload,
          current,
          beforeFingerprint,
        })
      } else
        operations.push({
          path,
          expected: current?.expected ?? null,
          beforeFingerprint,
          verifyTree: Boolean(current),
          ...payload,
        })
      changes.push(change)
      provided.push(
        ...components.map((component) => ({
          plugin: resource.name,
          resource: component,
        })),
      )
    } catch (error) {
      warnings.push(`${resource.name} → ${target.name}：${errorMessage(error)}`)
      skipped[keyOf(resource)] = errorMessage(error)
    }
  }
  if (!selective)
    for (const [id, entries] of installed) {
      if (desiredNames.has(id)) continue
      for (const current of entries) {
        if (current.managedBy) {
          warnings.push(
            `${current.resource.name} ${managedReason[current.managedBy]}`,
          )
          continue
        }
        const beforeFingerprint = fingerprint(packagePayload(current.resource))
        const change: SectionPlan['changes'][number] = {
          beforeHash: beforeFingerprint,
          contentHash: fingerprint([
            current.nativeId,
            current.enabled,
            beforeFingerprint,
            null,
          ]),
          action: 'delete',
          key: keyOf(current.resource),
          name: current.resource.name,
          kind: 'plugin',
          path: current.path,
        }
        if (native)
          pluginOperations.push({
            id: current.resource.id,
            current,
            beforeFingerprint,
          })
        else
          operations.push({
            path: current.path,
            expected: current.expected,
            beforeFingerprint,
            verifyTree: true,
          })
        changes.push(change)
      }
    }
  if (pluginOperations.length && !(await executable(target))) {
    warnings.push(`缺少 ${target.name} 的命令行程序，当前只可扫描已安装插件`)
    return {
      changes: [],
      operations: [],
      pluginOperations: [],
      notices,
      skipped,
    }
  }
  return {
    changes,
    operations,
    pluginOperations,
    provided,
    aligned,
    notices,
    ...(Object.keys(skipped).length && { skipped }),
  }
}
