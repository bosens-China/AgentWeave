import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse, stringify } from 'smol-toml'
import lockfile from 'proper-lockfile'
import { fingerprint, optional, readTree } from '../adapters/files.js'
import type { Tree } from '../adapters/types.js'
import { normalizeResource } from './resource.js'
import {
  decode,
  emptyTree,
  encode,
  indexFile,
  layout,
  legacy,
  readWorkspace,
  type Catalog,
  type State,
} from './workspace-layout.js'

// The staged directory contains both editable files and their source bindings.
// An interrupted swap leaves either the complete new directory or a recoverable old one.
async function publish(
  root: string,
  dir: string,
  before: Tree,
  after: Tree,
  exists: boolean,
  backup: string,
) {
  const stage = await mkdtemp(join(root, '.agentweave-stage-'))
  try {
    if (exists)
      await cp(dir, stage, {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      })
    const removed = Object.keys(before.files).filter(
      (p) => !Object.hasOwn(after.files, p),
    )
    const parents = new Set<string>()
    for (const p of removed) {
      await rm(join(stage, p))
      for (let parent = dirname(p); parent !== '.'; parent = dirname(parent))
        parents.add(parent)
    }
    for (const parent of [...parents].sort((a, b) => b.length - a.length)) {
      if (!(await readdir(join(stage, parent))).length)
        await rmdir(join(stage, parent))
    }
    for (const [p, bytes] of Object.entries(after.files)) {
      if (before.files[p] === bytes && before.modes?.[p] === after.modes?.[p])
        continue
      const path = join(stage, p)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      if (Object.hasOwn(before.files, p)) await rm(path)
      await writeFile(path, Buffer.from(bytes, 'base64'), {
        flag: 'wx',
        mode: after.modes?.[p] ? 0o700 : 0o600,
      })
    }
    const journal = join(root, '.agentweave-swap')
    await writeFile(journal, 'codex-directory-swap-v1', {
      flag: 'wx',
      mode: 0o600,
    })
    if (exists) {
      const current = await readTree(dir)
      if (
        !isDeepStrictEqual(current.files, before.files) ||
        !isDeepStrictEqual(current.modes, before.modes)
      )
        throw new Error('中央文件已被修改，请刷新后重试')
      await rename(dir, backup)
    }
    try {
      await rename(stage, dir)
    } catch (error) {
      if (exists) await rename(backup, dir)
      throw error
    }
    if (exists) await rm(backup, { recursive: true })
    await rm(journal)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function workspaceState<S, T>(
  root: string,
  callback: (data: State<S>) => T,
  writing = false,
): Promise<T> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const release = await lockfile.lock(join(root, '.workspace.lock'), {
    realpath: false,
    lockfilePath: join(root, '.workspace.lock'),
    stale: 120000,
    retries: { retries: 50, minTimeout: 20, maxTimeout: 200 },
  })
  try {
    const dir = join(root, 'codex'),
      backup = join(root, '.agentweave-previous')
    const journal = join(root, '.agentweave-swap')
    if (await optional(lstat, journal)) {
      if ((await readFile(journal, 'utf8')) !== 'codex-directory-swap-v1')
        throw new Error('中央仓库的恢复记录无法识别')
      if (await optional(lstat, backup)) {
        if (await optional(lstat, dir)) await rm(backup, { recursive: true })
        else await rename(backup, dir)
      }
      await rm(journal)
    } else if (await optional(lstat, backup))
      throw new Error(`仓库暂存位置已被占用：${backup}`)
    const info = await optional(lstat, dir)
    if (info && !info.isDirectory())
      throw new Error('中央 codex 路径必须是普通目录')
    const disk = info ? await readTree(dir) : emptyTree()
    const raw = disk.files[indexFile]
    const index: Catalog<S> = raw
      ? JSON.parse(decode(raw))
      : { version: 1, entries: [], sources: [] }
    if (index.version !== 1) throw new Error('不支持的中央目录版本')
    const data = readWorkspace(disk, index)
    const folders = new Set(
      data.resources
        .filter((r) => r.kind === 'skill' || r.kind === 'plugin')
        .map((r) => (r.kind === 'skill' ? 'skills/' : 'plugins/') + r.id),
    )
    const managedPaths = Object.keys(disk.files).filter(
      (path) =>
        path === indexFile ||
        path === 'config.toml' ||
        path === 'AGENTS.md' ||
        /^instructions\/[^/]+\.md$/.test(path) ||
        /^mcp\/[^/]+\.json$/.test(path) ||
        folders.has(path.split('/').slice(0, 2).join('/')),
    )

    if (!raw && (await optional(lstat, join(root, 'repository.sqlite')))) {
      const previous = legacy<S>(root)
      if (data.resources.length && previous.resources.length)
        throw new Error('中央目录和旧数据库均有资源，请先整理目录以免覆盖')
      if (previous.resources.length)
        data.resources = previous.resources.map(normalizeResource)
      data.sources = previous.sources
    }
    const migrated = !raw && !writing ? layout(data, index.primary) : undefined
    const result = callback(data)
    if (writing || !raw) {
      const next = migrated ?? layout(data, index.primary)
      const after: Tree = { files: { ...disk.files }, modes: { ...disk.modes } }
      const managed = new Set(managedPaths)
      for (const p of new Set([...managed, ...Object.keys(next.files)])) {
        if (
          disk.files[p] === next.files[p] &&
          disk.modes?.[p] === next.modes?.[p]
        )
          continue
        if (!managed.has(p) && Object.hasOwn(disk.files, p))
          throw new Error(`中央目录已有同路径文件：${p}`)
        if (p === 'config.toml' && disk.files[p]) {
          const doc = parse(decode(disk.files[p]))
          const servers =
            next.files[p] && parse(decode(next.files[p])).mcp_servers
          if (
            fingerprint(doc.mcp_servers) === fingerprint(servers || undefined)
          )
            continue
          if (servers) doc.mcp_servers = servers
          else delete doc.mcp_servers
          if (Object.keys(doc).length) {
            after.files[p] = encode(stringify(doc))
            continue
          }
        }
        if (Object.hasOwn(next.files, p)) after.files[p] = next.files[p]
        else delete after.files[p]
        if (next.modes?.[p]) after.modes![p] = next.modes[p]
        else delete after.modes![p]
      }
      if (
        !raw ||
        !isDeepStrictEqual(after.files, disk.files) ||
        !isDeepStrictEqual(after.modes, disk.modes ?? {})
      )
        await publish(root, dir, disk, after, !!info, backup)
    }
    return result
  } finally {
    await release()
  }
}
