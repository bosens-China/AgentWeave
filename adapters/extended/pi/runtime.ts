import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  OWNERSHIP_FILE,
  PACKAGE_FOLDER,
  buildPiPackageTree,
  decodeJson,
  encodeJson,
  extractSkillComponents,
  sourceOf,
  stripOwnership,
  type ReadPiSource,
  type PiEntry,
  type PiSnapshotState,
  type PluginResource,
  type SkillResource,
} from './shared.js'

function normalizeFsPath(value: string): string {
  let clean = value
  if (clean.startsWith('\\\\?\\UNC\\')) {
    clean = `\\\\${clean.slice(8)}`
  } else if (clean.startsWith('\\\\?\\')) {
    clean = clean.slice(4)
  }
  const resolved = resolve(clean)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function samePath(a: string, b: string): boolean {
  return normalizeFsPath(a) === normalizeFsPath(b)
}

export async function readPlugins({
  target,
  home,
  helpers,
}: {
  target: { root: string }
  home?: string
  helpers: {
    pathState: (p: string) => Promise<string | null>
    readTree: (dir: string) => Promise<{
      files: Record<string, string>
      modes?: Record<string, number>
    }>
  }
}) {
  const root = target.root
  const settingsPath = join(root, 'settings.json')
  const expected = await helpers.pathState(settingsPath)
  let settings: Record<string, unknown> = {}
  try {
    const raw = await readFile(settingsPath, 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/u, '')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>
    }
  } catch (error) {
    if (
      !(
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
    ) {
      throw new Error(`无法读取 Pi 全局设置 ${settingsPath}`, { cause: error })
    }
  }
  const packages = Array.isArray(settings.packages) ? settings.packages : []
  const managedRoot = join(root, PACKAGE_FOLDER)
  const entries: PiEntry[] = []
  const warnings: string[] = []

  for (const [index, declaration] of packages.entries()) {
    const source = sourceOf(declaration)
    if (
      typeof source !== 'string' ||
      !source ||
      (!isAbsolute(source) && /^[a-z][a-z+.-]*:|^github\.com\//iu.test(source))
    ) {
      continue
    }
    const expandedSource =
      source.startsWith('~/') || source.startsWith('~\\')
        ? join(home ?? homedir(), source.slice(2))
        : source
    const pkgPath = resolve(root, expandedSource)
    try {
      const info = await lstat(pkgPath)
      if (!info.isDirectory()) continue
      const tree = await helpers.readTree(pkgPath)
      const hasOwnership =
        samePath(dirname(pkgPath), managedRoot) &&
        Object.hasOwn(tree.files, OWNERSHIP_FILE)
      const marker = hasOwnership ? decodeJson(tree.files[OWNERSHIP_FILE]) : {}
      const isManaged = hasOwnership && marker.managedBy !== 'installer'
      const id = typeof marker.id === 'string' ? marker.id : basename(pkgPath)
      const name = typeof marker.name === 'string' ? marker.name : id
      const skills = extractSkillComponents(tree)
      entries.push({
        path: pkgPath,
        expected: await helpers.pathState(pkgPath),
        managed: isManaged,
        index,
        provided: skills,
        resource: {
          kind: 'plugin',
          id,
          name,
          files: tree.files,
          modes: tree.modes ?? {},
          components: skills,
        },
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warnings.push(`Pi 本地包 ${basename(pkgPath)} 读取失败：${msg}`)
    }
  }

  return {
    entries,
    warnings,
    state: {
      settings,
      settingsPath,
      expected,
      packages,
    } satisfies PiSnapshotState,
  }
}

export async function planPlugins({
  target,
  snapshot,
  desired,
  deletedPluginIds,
  warnings,
  helpers,
}: {
  target: { root: string }
  snapshot: { entries: PiEntry[]; state: PiSnapshotState }
  desired: Map<string, PluginResource>
  selective?: boolean
  deletedPluginIds?: Set<string>
  warnings: string[]
  helpers: {
    pathState: (p: string) => Promise<string | null>
    fingerprint: (v: unknown) => string
    readPluginSource?: ReadPiSource
  }
}) {
  const { settings, settingsPath, expected, packages } = snapshot.state
  const nextPackages: unknown[] = [...packages]
  const changes: Array<Record<string, unknown>> = []
  const operations: Array<Record<string, unknown>> = []
  const cleanup = new Map<string, Record<string, unknown>>()
  const aligned: Array<Record<string, unknown>> = []
  const provided: Array<{ plugin: string; resource: SkillResource }> = []
  const desiredIds = new Set([...desired.keys()].map((id) => id.toLowerCase()))

  const managedRoot = join(target.root, PACKAGE_FOLDER)
  function isOwnedPackageDir(entry: PiEntry) {
    return (
      entry.managed ||
      (samePath(dirname(entry.path), managedRoot) &&
        Object.hasOwn(entry.resource.files ?? {}, OWNERSHIP_FILE))
    )
  }

  function removeOldDir(entry: PiEntry) {
    if (!isOwnedPackageDir(entry)) return
    cleanup.set(entry.path, {
      path: entry.path,
      expected: entry.expected,
      beforeFingerprint: helpers.fingerprint({
        files: entry.resource.files,
        modes: entry.resource.modes ?? {},
      }),
      deferBusyDelete: {
        targetId: 'pi',
        targetName: 'Pi',
        pluginName: entry.resource.id,
        reason: 'pi-old-package',
      },
    })
  }

  function uninstall(current: PiEntry) {
    nextPackages[current.index] = undefined
    removeOldDir(current)
    changes.push({
      beforeHash: helpers.fingerprint({
        files: current.resource.files,
        modes: current.resource.modes ?? {},
      }),
      contentHash: helpers.fingerprint([current.path, null]),
      action: 'delete',
      key: `plugin:${current.resource.id}`,
      name: current.resource.name,
      kind: 'plugin',
      path: current.path,
    })
  }

  for (const resource of desired.values()) {
    const current = snapshot.entries.find(
      (entry) => entry.resource.id.toLowerCase() === resource.id.toLowerCase(),
    )
    const built = buildPiPackageTree(resource, helpers.readPluginSource)
    if (!built) {
      if (current?.managed) uninstall(current)
      warnings.push(
        `${resource.name} → Pi：插件不含 Skill 或 Pi 扩展，跳过本地包，单独分发其余组件`,
      )
      continue
    }
    const { tree: converted, skillComponents } = built
    if (
      current &&
      helpers.fingerprint(stripOwnership(current.resource)) ===
        helpers.fingerprint(converted)
    ) {
      aligned.push({
        id: resource.id,
        path: current.path,
        local: helpers.fingerprint({
          files: current.resource.files,
          modes: current.resource.modes ?? {},
        }),
      })
      for (const skill of skillComponents) {
        provided.push({ plugin: resource.name, resource: skill })
      }
      continue
    }

    const payload = {
      files: {
        ...converted.files,
        [OWNERSHIP_FILE]: encodeJson({ id: resource.id, name: resource.name }),
      },
      modes: converted.modes,
    }
    const sig = helpers.fingerprint(payload)
    const destPath = join(
      target.root,
      PACKAGE_FOLDER,
      `${resource.id}-${sig.slice(0, 16)}`,
    )
    if (current && samePath(current.path, destPath)) {
      operations.push({
        path: destPath,
        expected: current.expected,
        verifyTree: true,
        beforeFingerprint: helpers.fingerprint({
          files: current.resource.files,
          modes: current.resource.modes ?? {},
        }),
        ...payload,
      })
    } else {
      if (!(await helpers.pathState(destPath))) {
        operations.push({ path: destPath, expected: null, ...payload })
      }
      if (current) {
        const decl = nextPackages[current.index]
        nextPackages[current.index] =
          decl && typeof decl === 'object'
            ? { ...(decl as Record<string, unknown>), source: destPath }
            : destPath
        removeOldDir(current)
      } else {
        nextPackages.push(destPath)
      }
    }
    for (const skill of skillComponents) {
      provided.push({ plugin: resource.name, resource: skill })
    }
    changes.push({
      ...(current && {
        beforeHash: helpers.fingerprint({
          files: current.resource.files,
          modes: current.resource.modes ?? {},
        }),
      }),
      afterHash: sig,
      contentHash: helpers.fingerprint([
        current?.path ?? null,
        destPath,
        payload,
      ]),
      action: current ? 'overwrite' : 'add',
      key: `plugin:${resource.id}`,
      name: resource.name,
      kind: 'plugin',
      path: destPath,
    })
  }

  const deletedIds = new Set(
    [...(deletedPluginIds ?? [])].map((id) => id.toLowerCase()),
  )
  // vNext: never implicitly delete untracked Pi packages during sync; only uninstall when explicitly requested in deletedPluginIds.
  for (const current of snapshot.entries) {
    const currentId = current.resource.id.toLowerCase()
    if (desiredIds.has(currentId)) continue
    if (!deletedIds.has(currentId)) continue
    uninstall(current)
  }

  if (nextPackages.some((item, index) => item !== packages[index])) {
    const filtered = nextPackages.filter((item) => item !== undefined)
    operations.push({
      path: settingsPath,
      expected,
      text: `${JSON.stringify({ ...settings, packages: filtered }, null, 2)}\n`,
      beforeFingerprint: helpers.fingerprint(settings),
    })
  }
  operations.push(...cleanup.values())

  return {
    changes,
    operations,
    pluginOperations: [],
    provided,
    aligned,
  }
}
