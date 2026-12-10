import type { Resource, StandardMcpDocument } from '@agentweave/protocol'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parse } from 'smol-toml'
import { checkName, fingerprint, object } from '../adapters/files.js'
import type { Tree } from '../adapters/types.js'
import { decodeServer, normalizeMcpConfig } from '../adapters/mcp/mcp-format.js'
import {
  parsePluginWithAdapters,
  type ExternalDiscoverAdapter,
} from './plugin/plugin-discover.js'
import { normalizeResource, resourceKey } from './resource.js'
import { skillName, utf8Text } from './validation.js'

export type Entry = Omit<Resource, 'files' | 'modes' | 'text'> & {
  signature?: string
}
export type Catalog<S> = {
  version: 1 | 2
  entries: Entry[]
  primary?: string
  sources: S[]
}
export type State<S> = { resources: Resource[]; sources: S[] }
export const indexFile = '.agentweave-index.json'
export const storeDirName = 'store'
export const legacyStoreDirName = 'codex'
export const mcpStoreFile = 'mcp.json'

const legacyCodexTarget = {
  id: 'codex',
  name: 'Codex',
  mcp: { variant: 'codex' },
}

export const encode = (s: string) => Buffer.from(s).toString('base64')
export const decode = (s: string) => utf8Text(Buffer.from(s, 'base64'))
export const emptyTree = (): Tree => ({
  files: Object.create(null),
  modes: Object.create(null),
})

export function readWorkspace<S>(
  tree: Tree,
  index: Catalog<S>,
  externalAdapters: ExternalDiscoverAdapter[] = [],
): State<S> {
  const entries = new Map(
    index.entries.map((entry) => [resourceKey(entry), entry]),
  )
  const resources: Resource[] = []
  const ids = new Set<string>()
  const add = (resource: Resource) => {
    const clean = normalizeResource(resource)
    const key = resourceKey(clean).normalize('NFC').toLowerCase()
    if (ids.has(key))
      throw new Error(`中央目录中资源重名：${resourceKey(clean)}`)
    ids.add(key)
    resources.push(clean)
  }

  const packages = new Map<string, Tree>()
  for (const [path, bytes] of Object.entries(tree.files)) {
    const match = /^(skills|plugins)\/([^/]+)\/(.+)$/.exec(path)
    if (!match) continue
    const [, type, id, file] = match
    const folder = `${type}/${id}`
    const payload = packages.get(folder) ?? emptyTree()
    payload.files[file] = bytes
    if (tree.modes?.[path]) payload.modes![file] = tree.modes[path]
    packages.set(folder, payload)
  }

  for (const [folder, payload] of packages) {
    const [type, id] = folder.split('/')
    const kind = type === 'skills' ? 'skill' : 'plugin'
    const meta = entries.get(`${kind}:${id}`)
    if (kind === 'skill') {
      if (!Object.hasOwn(payload.files, 'SKILL.md')) {
        if (meta) throw new Error(`${folder}/SKILL.md 缺失`)
        continue
      }
      add({
        ...meta,
        id,
        kind,
        name: skillName(decode(payload.files['SKILL.md']), meta?.name ?? id),
        ...payload,
      })
    } else {
      // Strip legacy generated Codex manifest if migrating from an older catalog
      const legacyGenerated = (
        meta as (Entry & { generatedManifest?: string }) | undefined
      )?.generatedManifest
      if (
        legacyGenerated &&
        payload.files['.codex-plugin/plugin.json'] === legacyGenerated
      ) {
        delete payload.files['.codex-plugin/plugin.json']
      }
      const signature = fingerprint(payload)
      if (meta?.signature === signature) {
        if (meta.components) add({ ...meta, ...payload })
        else {
          try {
            const parsed = parsePluginWithAdapters(
              payload.files,
              payload.modes,
              meta.format,
              true,
              externalAdapters,
            )
            if (!parsed) throw new Error('缺少插件清单')
            add({ ...meta, ...parsed, ...payload, id })
          } catch {
            add({
              ...meta,
              ...payload,
              unsupported: [...(meta.unsupported ?? []), '旧版组件清单需核对'],
            })
          }
        }
      } else {
        const parsed = parsePluginWithAdapters(
          payload.files,
          payload.modes,
          meta?.format,
          true,
          externalAdapters,
        )
        if (!parsed) throw new Error(`${folder} 缺少可识别的插件清单`)
        add({
          ...parsed,
          id,
          tags: meta?.tags,
          sourceFormat: meta?.sourceFormat,
        })
      }
    }
  }

  function instruction(id: string, raw: string) {
    const meta = entries.get(`instructions:${id}`)
    add({
      kind: 'instructions',
      id,
      name: meta?.name ?? 'AGENTS.md',
      tags: meta?.tags,
      text: decode(raw),
    })
  }
  if (Object.hasOwn(tree.files, 'AGENTS.md'))
    instruction(index.primary ?? 'agents', tree.files['AGENTS.md'])

  for (const [path, raw] of Object.entries(tree.files)) {
    const extra = /^instructions\/([^/]+)\.md$/.exec(path)
    if (extra) instruction(extra[1], raw)
    // Support hand-dropped or legacy per-server JSON files under mcp/*.json
    const perFileMcp = /^mcp\/([^/]+)\.json$/.exec(path)
    if (perFileMcp) {
      const id = perFileMcp[1]
      const meta = entries.get(`mcp:${id}`)
      add({
        kind: 'mcp',
        id,
        name: meta?.name ?? id,
        tags: meta?.tags,
        config: normalizeMcpConfig(JSON.parse(decode(raw))),
      })
    }
  }

  // Primary neutral MCP storage: `mcp.json` (`{ "mcpServers": { ... } }`)
  if (Object.hasOwn(tree.files, mcpStoreFile)) {
    const rawDoc = JSON.parse(
      decode(tree.files[mcpStoreFile]).replace(/^\uFEFF/u, ''),
    ) as unknown
    if (!object(rawDoc)) throw new Error(`${mcpStoreFile} 必须是 JSON 对象`)
    const servers = rawDoc.mcpServers ?? {}
    if (!object(servers))
      throw new Error(`${mcpStoreFile} 的 mcpServers 必须是对象`)
    for (const [id, rawServer] of Object.entries(servers)) {
      const meta = entries.get(`mcp:${id}`)
      const config = normalizeMcpConfig(rawServer)
      add({
        kind: 'mcp',
        id,
        name: meta?.name ?? id,
        tags: meta?.tags,
        config,
      })
    }
  }

  // Legacy migration fallback: read Codex `config.toml` if present (e.g. from pre-v2 `codex/` folder)
  if (Object.hasOwn(tree.files, 'config.toml')) {
    const document = parse(decode(tree.files['config.toml']))
    if (document.mcp_servers !== undefined && !object(document.mcp_servers))
      throw new Error('config.toml 的 mcp_servers 必须是表')
    for (const [id, raw] of Object.entries(document.mcp_servers ?? {})) {
      if (ids.has(`mcp:${id}`.normalize('NFC').toLowerCase())) continue
      const meta = entries.get(`mcp:${id}`)
      let config = decodeServer(raw, legacyCodexTarget)
      if (meta?.signature === fingerprint(raw) && meta.config)
        config = meta.config
      else if (object(meta?.config?.options)) {
        const options = { ...meta.config.options }
        delete options.codex
        Object.assign(options, config.options)
        if (Object.keys(options).length) config.options = options
      }
      add({
        kind: 'mcp',
        id,
        name: meta?.name ?? id,
        tags: meta?.tags,
        config,
      })
    }
  }

  return { resources, sources: index.sources }
}

export function layout<S>(state: State<S>, preferred?: string) {
  const tree = emptyTree()
  const entries: Entry[] = []
  const instructions = state.resources.filter((r) => r.kind === 'instructions')
  const primary =
    instructions.find((r) => r.id === preferred)?.id ??
    instructions.find((r) => r.id === 'agents')?.id ??
    instructions[0]?.id

  const mcpServers: Record<string, Record<string, unknown>> = Object.create(
    null,
  )

  for (const r of state.resources) {
    const { files, modes, text, components: _components, ...meta } = r
    checkName(r.id)
    const entry: Entry = { ...meta }
    if (r.kind === 'skill' || r.kind === 'plugin') {
      const prefix = `${r.kind === 'skill' ? 'skills' : 'plugins'}/${r.id}/`
      for (const [p, bytes] of Object.entries(files ?? {}))
        tree.files[prefix + p] = bytes
      for (const [p, mode] of Object.entries(modes ?? {}))
        tree.modes![prefix + p] = mode
      if (r.kind === 'plugin') {
        entry.signature = fingerprint({ files, modes: modes ?? {} })
      }
    } else if (r.kind === 'instructions') {
      tree.files[r.id === primary ? 'AGENTS.md' : `instructions/${r.id}.md`] =
        encode(text!)
    } else {
      const cleanConfig = normalizeMcpConfig(r.config)
      mcpServers[r.id] = cleanConfig
      entry.config = cleanConfig
      entry.signature = fingerprint(cleanConfig)
    }
    entries.push(entry)
  }

  if (Object.keys(mcpServers).length) {
    const doc: StandardMcpDocument = {
      mcpServers: mcpServers as StandardMcpDocument['mcpServers'],
    }
    tree.files[mcpStoreFile] = encode(`${JSON.stringify(doc, null, 2)}\n`)
  }

  const catalog: Catalog<S> = {
    version: 2,
    primary,
    entries,
    sources: state.sources,
  }
  tree.files[indexFile] = encode(`${JSON.stringify(catalog)}\n`)
  return tree
}

export function legacy<S>(root: string): State<S> {
  const db = new DatabaseSync(join(root, 'repository.sqlite'), {
    readOnly: true,
  })
  try {
    const row = db.prepare('SELECT data FROM state WHERE id = 1').get()
    return row && typeof row.data === 'string'
      ? JSON.parse(row.data)
      : { resources: [], sources: [] }
  } finally {
    db.close()
  }
}
