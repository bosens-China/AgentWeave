import type { Resource } from '@agentweave/protocol'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parse, stringify } from 'smol-toml'
import { checkName, fingerprint, object } from '../adapters/files.js'
import type { Tree } from '../adapters/types.js'
import { decodeServer, encodeServer } from '../adapters/mcp-format.js'
import { piPackageResource } from '../adapters/pi-plugins.js'
import { pluginFromFiles } from './plugin.js'
import { normalizeResource, resourceKey } from './resource.js'
import { skillName, utf8Text } from './validation.js'

export type Entry = Omit<Resource, 'files' | 'modes' | 'text'> & {
  signature?: string
  generatedManifest?: string
}
export type Catalog<S> = {
  version: 1
  entries: Entry[]
  primary?: string
  sources: S[]
}
export type State<S> = { resources: Resource[]; sources: S[] }
export const indexFile = '.agentweave-index.json'

const codexManifest = '.codex-plugin/plugin.json'
const codex = { id: 'codex', name: 'Codex', mcp: { variant: 'codex' } }
export const encode = (s: string) => Buffer.from(s).toString('base64')
export const decode = (s: string) => utf8Text(Buffer.from(s, 'base64'))
export const emptyTree = (): Tree => ({
  files: Object.create(null),
  modes: Object.create(null),
})

export function readWorkspace<S>(tree: Tree, index: Catalog<S>): State<S> {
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
    const [, type, id, file] = match,
      folder = type + '/' + id
    const payload = packages.get(folder) ?? emptyTree()
    payload.files[file] = bytes
    if (tree.modes?.[path]) payload.modes![file] = tree.modes[path]
    packages.set(folder, payload)
  }
  for (const [folder, payload] of packages) {
    const [type, id] = folder.split('/')
    const kind = type === 'skills' ? 'skill' : 'plugin'
    const meta = entries.get(kind + ':' + id)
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
      const editedManifest = Boolean(
        meta?.generatedManifest &&
        payload.files[codexManifest] !== meta.generatedManifest,
      )
      if (editedManifest && !payload.files[codexManifest])
        throw new Error(folder + ' 中央 Codex 清单缺失')
      if (
        meta?.generatedManifest &&
        payload.files[codexManifest] === meta.generatedManifest
      )
        delete payload.files[codexManifest]
      const signature = fingerprint(payload)
      if (meta?.signature === signature) {
        if (meta.components) add({ ...meta, ...payload })
        else {
          // Early catalogs may contain a payload without a component index.
          try {
            const parsed =
              meta.format === 'pi'
                ? piPackageResource(payload, id)
                : pluginFromFiles(
                    payload.files,
                    payload.modes,
                    meta.format,
                    true,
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
        const parsed = editedManifest
          ? pluginFromFiles(payload.files, payload.modes, 'codex', true)
          : meta?.format === 'pi' ||
              (!meta &&
                payload.files['package.json'] &&
                !pluginFromFiles(payload.files, payload.modes))
            ? piPackageResource(payload, id)
            : pluginFromFiles(payload.files, payload.modes, meta?.format, true)
        if (!parsed) throw new Error(`${folder} 缺少可识别的插件清单`)
        add({
          ...parsed,
          id,
          tags: meta?.tags,
          sourceFormat:
            meta?.sourceFormat ?? (editedManifest ? meta?.format : undefined),
        })
      }
    }
  }
  function instruction(id: string, raw: string) {
    const meta = entries.get('instructions:' + id)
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
    const fallback = /^mcp\/([^/]+)\.json$/.exec(path)
    if (fallback) {
      const id = fallback[1],
        meta = entries.get('mcp:' + id)
      add({
        kind: 'mcp',
        id,
        name: meta?.name ?? id,
        tags: meta?.tags,
        config: JSON.parse(decode(raw)),
      })
    }
  }
  const document = tree.files['config.toml']
    ? parse(decode(tree.files['config.toml']))
    : {}
  if (document.mcp_servers !== undefined && !object(document.mcp_servers))
    throw new Error('config.toml 的 mcp_servers 必须是表')
  for (const [id, raw] of Object.entries(document.mcp_servers ?? {})) {
    const meta = entries.get('mcp:' + id)
    let config = decodeServer(raw, codex)
    if (meta?.signature === fingerprint(raw) && meta.config)
      config = meta.config
    else if (object(meta?.config?.options)) {
      const options = { ...meta.config.options }
      delete options.codex
      Object.assign(options, config.options)
      if (Object.keys(options).length) config.options = options
    }
    add({ kind: 'mcp', id, name: meta?.name ?? id, tags: meta?.tags, config })
  }
  return { resources, sources: index.sources }
}

function codexPluginManifest(resource: Resource) {
  const files = resource.files ?? {}
  if (
    !resource.format ||
    ['portable', 'codex'].includes(resource.format) ||
    files[codexManifest]
  )
    return
  const skills = new Set<string>()
  const discovered =
    resource.format === 'pi'
      ? resource
      : pluginFromFiles(files, resource.modes, resource.format, true)
  for (const skill of discovered?.components ?? []) {
    if (skill.kind !== 'skill') continue
    const marker =
      skill.sourcePath ??
      Object.keys(files).find(
        (p) =>
          p.endsWith('/SKILL.md') &&
          files[p] === skill.files?.['SKILL.md'] &&
          dirname(p).split('/').at(-1) === skill.id,
      )
    if (marker && dirname(marker) !== '.') skills.add('./' + dirname(marker))
  }
  const manifestFile = [
    '.claude-plugin/plugin.json',
    '.cursor-plugin/plugin.json',
    '.antigravity-plugin/plugin.json',
    '.gemini-plugin/plugin.json',
    'plugin.json',
  ].find((p) => files[p])
  const source = manifestFile
    ? JSON.parse(decode(files[manifestFile]).replace(/^\uFEFF/, ''))
    : {}
  const mcpServers =
    source.mcpServers ?? (files['.mcp.json'] ? './.mcp.json' : undefined)
  return encode(
    JSON.stringify(
      {
        name: resource.id,
        description: source.description,
        skills: [...skills],
        mcpServers,
      },
      null,
      2,
    ) + '\n',
  )
}

export function layout<S>(state: State<S>, preferred?: string) {
  const tree = emptyTree()
  const entries: Entry[] = []
  const instructions = state.resources.filter((r) => r.kind === 'instructions')
  const primary =
    instructions.find((r) => r.id === preferred)?.id ??
    instructions.find((r) => r.id === 'agents')?.id ??
    instructions[0]?.id
  const servers: Record<string, unknown> = Object.create(null)
  for (const r of state.resources) {
    const { files, modes, text, ...meta } = r
    checkName(r.id)
    const entry: Entry = { ...meta }
    if (r.kind === 'skill' || r.kind === 'plugin') {
      const prefix =
        (r.kind === 'skill' ? 'skills' : 'plugins') + '/' + r.id + '/'
      for (const [p, bytes] of Object.entries(files ?? {}))
        tree.files[prefix + p] = bytes
      for (const [p, mode] of Object.entries(modes ?? {}))
        tree.modes![prefix + p] = mode
      if (r.kind === 'plugin') {
        entry.signature = fingerprint({ files, modes: modes ?? {} })
        const generated = codexPluginManifest(r)
        if (generated) {
          entry.generatedManifest = generated
          tree.files[prefix + codexManifest] = generated
        }
      }
    } else if (r.kind === 'instructions') {
      tree.files[
        r.id === primary ? 'AGENTS.md' : 'instructions/' + r.id + '.md'
      ] = encode(text!)
    } else {
      try {
        servers[r.id] = encodeServer(r, codex)
        entry.signature = fingerprint(servers[r.id])
      } catch {
        tree.files['mcp/' + r.id + '.json'] = encode(
          JSON.stringify(r.config, null, 2) + '\n',
        )
      }
    }
    entries.push(entry)
  }
  if (Object.keys(servers).length)
    tree.files['config.toml'] = encode(stringify({ mcp_servers: servers }))
  const catalog: Catalog<S> = {
    version: 1,
    primary,
    entries,
    sources: state.sources,
  }
  tree.files[indexFile] = encode(JSON.stringify(catalog) + '\n')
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
