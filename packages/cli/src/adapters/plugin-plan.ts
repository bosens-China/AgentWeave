import {
  AGENTWEAVE_CONFIG_FILES,
  BUILTIN_COMPILE_SPECS,
  RESERVED_DOT_DIRS,
  compilePlugin,
  compileSpecFromExternal,
  extractPluginSource,
  type PluginSource,
  type TargetCompileSpec,
} from '@agentweave/core'
import type { ExternalPluginSpec, Resource } from '@agentweave/protocol'
import { join } from 'node:path'
import { errorMessage } from '../errors.js'
import { pluginFromFiles, pluginFromFilesWithSpec } from '../central/plugin.js'
import { checkName, fingerprint, keyOf, pathState } from './files.js'
import { relocateServer, runtimeTree } from './plugin-runtime.js'
import { encodeServer } from './mcp-format.js'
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

type ConvertPluginLocation =
  | { kind: NativePluginKind }
  | { kind: 'custom'; spec: ExternalPluginSpec }

const managedReason = {
  builtin: '是平台内置插件，本次保留',
  'unverified-bundle': '的随附清单无法核实，本次保留',
  account: '由 Claude 账号同步，请在 Claude Code 中管理',
} as const

function packagePayload(resource: Resource): Tree {
  return { files: resource.files ?? {}, modes: resource.modes ?? {} }
}

function isCoreMultiPlatformSource(
  files: Tree['files'] | undefined,
  privateDir?: string,
): boolean {
  if (!files) return false
  if (AGENTWEAVE_CONFIG_FILES.some((file) => Object.hasOwn(files, file)))
    return true
  return Object.keys(files).some((path) => {
    if (path.startsWith('rules/')) return true
    const top = path.split('/')[0]
    if (privateDir && path.includes('/') && top === privateDir) return true
    return (
      path.includes('/') &&
      !RESERVED_DOT_DIRS.has(top) &&
      /^\.[a-z0-9][a-z0-9_-]{0,63}$/.test(top)
    )
  })
}

function targetCompileSpecFor(
  target: Pick<NativeTarget, 'id' | 'name'> & { plugin: ConvertPluginLocation },
): TargetCompileSpec {
  if (target.plugin.kind === 'custom') {
    return compileSpecFromExternal({
      id: target.id,
      name: target.name,
      pluginSpec: target.plugin.spec,
    })
  }
  return BUILTIN_COMPILE_SPECS[target.plugin.kind]
}

function buildFallbackSource(resource: Resource): PluginSource {
  const skills = (resource.components ?? [])
    .filter(
      (item) =>
        item.kind === 'skill' &&
        item.files &&
        Object.hasOwn(item.files, 'SKILL.md'),
    )
    .map((item) => ({
      id: checkName(item.id),
      files: item.files!,
      ...(item.modes && { modes: item.modes }),
    }))
  const mcps = (resource.components ?? [])
    .filter((item) => item.kind === 'mcp' && item.config)
    .map((item) => ({
      id: checkName(item.id),
      config: item.config!,
    }))
  return {
    config: {
      outDir: 'dist',
      targets: ['codex', 'claude', 'cursor', 'antigravity'],
      explicitTargets: false,
      marketplace: { enabled: false },
      copy: [],
      adapters: [],
    },
    meta: {
      id: checkName(resource.id),
      name: checkName(resource.id),
      description: resource.name,
    },
    skills,
    mcps,
    agents: [],
    rules: [],
    platforms: {},
  }
}

export function convertPlugin(
  resource: Resource,
  target: Pick<NativeTarget, 'id' | 'name'> & {
    plugin?: ConvertPluginLocation
  },
  warnings: string[],
): Tree {
  if (!target.plugin) throw new Error(`${target.name} 不支持此插件格式`)
  const pluginLocation = target.plugin
  const format = pluginLocation.kind
  const targetPrivateDir =
    pluginLocation.kind === 'custom'
      ? pluginLocation.spec.privateDir
      : undefined
  const multiPlatformSource = isCoreMultiPlatformSource(
    resource.files,
    targetPrivateDir,
  )
  if (
    format !== 'custom' &&
    !multiPlatformSource &&
    (resource.format === format ||
      (format === 'codex' && resource.format === 'portable'))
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

  const targetSpec = targetCompileSpecFor({
    id: target.id,
    name: target.name,
    plugin: pluginLocation,
  })
  const sourcePlatform =
    resource.format && resource.format !== 'portable'
      ? resource.format
      : 'codex'

  let source: PluginSource
  const privateDirMap = targetPrivateDir
    ? { [targetPrivateDir]: target.id }
    : undefined
  if (resource.files && Object.keys(resource.files).length) {
    try {
      source = extractPluginSource(
        { files: resource.files, modes: resource.modes },
        sourcePlatform,
        undefined,
        privateDirMap ? { privateDirMap } : undefined,
      )
      source.meta.id = checkName(resource.id)
      source.meta.name = checkName(resource.id)
    } catch {
      source = buildFallbackSource(resource)
    }
  } else {
    source = buildFallbackSource(resource)
  }

  // Keep decoded MCP components authoritative when available on the resource.
  const componentMap = new Map<string, Resource>()
  for (const item of resource.components ?? []) {
    if (item.kind === 'mcp') componentMap.set(item.id, item)
  }
  if (componentMap.size) {
    source.mcps = [...componentMap.values()].map((item) => ({
      id: checkName(item.id),
      config: item.config ?? {},
    }))
  }

  // Check unsupported components that are NOT handled by agents/rules/target overlay.
  const unsupported = new Set(resource.unsupported ?? [])
  if (source.agents.length && targetSpec.supportsAgents)
    unsupported.delete('agents')
  if (source.rules.length && targetSpec.rulesFormat !== 'none')
    unsupported.delete('rules')
  const hasTargetHooks = Boolean(
    source.platforms[targetSpec.id] &&
    Object.keys(source.platforms[targetSpec.id].files).some(
      (p) => p === 'hooks.json' || p.startsWith('hooks/'),
    ),
  )
  if (hasTargetHooks) unsupported.delete('hooks')
  for (const item of resource.components ?? []) {
    if (item.kind !== 'skill' && item.kind !== 'mcp') {
      unsupported.add(item.kind === 'instructions' ? 'AGENTS.md' : item.kind)
    }
  }

  const compiled = compilePlugin(source, targetSpec, {
    encodeServer: ({ id, config, target: spec, warnings: compileWarnings }) => {
      const item: Resource = componentMap.get(id) ?? {
        kind: 'mcp',
        id,
        name: id,
        config,
      }
      const variant = ['claude', 'antigravity'].includes(spec.mcpVariant)
        ? spec.mcpVariant
        : spec.mcpVariant === 'codex'
          ? 'standard'
          : spec.mcpVariant
      const resolved = relocateServer(
        resource,
        item,
        spec.rootVariable && `${spec.rootVariable}/.agentweave-runtime`,
      )
      const encoded = encodeServer(
        resolved,
        { id: target.id, name: target.name, mcp: { variant } },
        {},
        compileWarnings,
      )
      if (spec.portableMcpTypes) {
        if (item.config?.type === 'sse')
          throw new Error('便携插件格式无法表达 SSE')
        encoded.type = item.config?.url ? 'streamable-http' : 'stdio'
      }
      if (resolved !== item) {
        const runtime = runtimeTree(resource)
        return {
          config: encoded,
          runtimeFiles: {
            files: runtime.files,
            modes: resource.modes,
          },
        }
      }
      return { config: encoded }
    },
  })

  warnings.push(...compiled.warnings)
  if (unsupported.size && !multiPlatformSource) {
    warnings.push(
      `${resource.name} → ${target.name}：无法随插件转换 ${[...unsupported].join('、')}`,
    )
  }

  return {
    files: compiled.tree.files,
    modes: compiled.tree.modes ?? {},
  }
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
  const native = kind === 'codex' || kind === 'claude'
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
      const delivered =
        target.plugin.kind === 'custom'
          ? pluginFromFilesWithSpec(
              payload.files,
              payload.modes,
              target.plugin.spec,
            )
          : pluginFromFiles(payload.files, payload.modes, target.plugin.kind)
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
