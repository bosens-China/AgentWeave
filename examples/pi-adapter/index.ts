import { defineAdapter } from '@agentweave/core'
import { lstat, readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

const PACKAGE_FOLDER = 'agentweave-packages'
const OWNERSHIP_FILE = '.agentweave-package.json'
const MANIFEST_FILE = 'package.json'

type TreePayload = {
  files?: Record<string, string>
  modes?: Record<string, number>
}

type SkillResource = {
  kind: 'skill'
  id: string
  name: string
  files?: Record<string, string>
  modes?: Record<string, number>
}

type PluginResource = {
  kind: 'plugin'
  id: string
  name: string
  files?: Record<string, string>
  modes?: Record<string, number>
  components?: Array<SkillResource | { kind: string; id: string; name: string }>
}

type PiEntry = {
  path: string
  expected: string | null
  managed: boolean
  index: number
  provided: SkillResource[]
  resource: PluginResource
}

type PiSnapshotState = {
  settings: Record<string, unknown>
  settingsPath: string
  expected: string | null
  packages: unknown[]
}

function encodeJson(value: unknown): string {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8').toString(
    'base64',
  )
}

function decodeJson(base64: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(base64, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/u, ''),
  ) as Record<string, unknown>
}

function sourceOf(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (
    entry &&
    typeof entry === 'object' &&
    'source' in entry &&
    typeof (entry as { source?: unknown }).source === 'string'
  ) {
    return (entry as { source: string }).source
  }
  return undefined
}

function skillNameFromMarkdown(text: string, fallback: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  if (!match) return fallback
  const nameLine =
    /^\s*["']?name["']?\s*:\s*["']?([^"'\n#]+?)["']?\s*(?:#.*)?$/mu.exec(
      match[1],
    )
  return nameLine?.[1]?.trim() || fallback
}

function extractSkillComponents(payload: TreePayload): SkillResource[] {
  const groups = new Map<
    string,
    { files: Record<string, string>; modes: Record<string, number> }
  >()
  for (const [filePath, data] of Object.entries(payload.files ?? {})) {
    const match = /^skills\/([^/]+)\/(.+)$/u.exec(filePath)
    if (!match) continue
    const [, id, rel] = match
    const bucket = groups.get(id) ?? { files: {}, modes: {} }
    bucket.files[rel] = data
    if (payload.modes?.[filePath]) bucket.modes[rel] = payload.modes[filePath]
    groups.set(id, bucket)
  }
  const skills: SkillResource[] = []
  for (const [id, bucket] of [...groups.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!Object.hasOwn(bucket.files, 'SKILL.md')) continue
    const text = Buffer.from(bucket.files['SKILL.md'], 'base64').toString(
      'utf8',
    )
    skills.push({
      kind: 'skill',
      id,
      name: skillNameFromMarkdown(text, id),
      files: bucket.files,
      ...(Object.keys(bucket.modes).length ? { modes: bucket.modes } : {}),
    })
  }
  return skills
}

function stripOwnership(payload: TreePayload) {
  const files = { ...(payload.files ?? {}) }
  const modes = { ...(payload.modes ?? {}) }
  delete files[OWNERSHIP_FILE]
  delete modes[OWNERSHIP_FILE]
  return { files, modes }
}

function buildPiPackageTree(resource: PluginResource) {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const skillComponents: SkillResource[] = []
  for (const item of resource.components ?? []) {
    if (item.kind !== 'skill') continue
    const skill = item as SkillResource
    if (!skill.files?.['SKILL.md']) continue
    const prefix = `skills/${skill.id}/`
    for (const [rel, bytes] of Object.entries(skill.files)) {
      files[`${prefix}${rel}`] = bytes
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      modes[`${prefix}${rel}`] = mode
    }
    skillComponents.push(skill)
  }
  if (!skillComponents.length) return null
  files[MANIFEST_FILE] = encodeJson({
    name: `agentweave-${resource.id.toLowerCase()}`,
    version: '1.0.0',
    keywords: ['pi-package'],
    pi: { skills: ['./skills'] },
  })
  return { tree: { files, modes }, skillComponents }
}

/**
 * Pi 外部平台插件驱动（TypeScript 原生编写，pluginSupport: "partial"）
 *
 * - Skills：转换并安装为 Pi 本地包（~/.pi/agent/agentweave-packages/ + settings.json）
 * - MCP：不纳入本地包，交由 AgentWeave 核心或独立安装器写入 ~/.pi/agent/mcp.json
 */
const piAdapter = defineAdapter({
  id: 'pi',
  name: 'Pi',
  root: '~/.pi/agent',
  usesSharedSkills: true,
  skills: '~/.pi/agent/skills',
  flatSkills: true,
  instructions: '~/.pi/agent/AGENTS.md',
  mcp: {
    path: '~/.pi/agent/mcp.json',
    key: 'mcpServers',
    format: 'jsonc',
    variant: 'standard',
  },
  detectCommands: ['pi'],
  privateDir: '.pi',
  pluginSupport: 'partial',

  compile(source) {
    const files: Record<string, string> = {}
    const modes: Record<string, number> = {}
    const warnings: string[] = []
    for (const skill of source.skills ?? []) {
      const prefix = `skills/${skill.id}/`
      for (const [rel, data] of Object.entries(skill.files ?? {})) {
        files[`${prefix}${rel}`] = data
      }
      for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
        modes[`${prefix}${rel}`] = mode
      }
    }
    if (source.assets) {
      for (const [rel, data] of Object.entries(source.assets.files ?? {})) {
        if (!Object.hasOwn(files, rel)) files[rel] = data
      }
      for (const [rel, mode] of Object.entries(source.assets.modes ?? {})) {
        if (!Object.hasOwn(modes, rel)) modes[rel] = mode
      }
    }
    const overlay = source.platforms?.pi
    if (overlay) {
      for (const [rel, data] of Object.entries(overlay.files ?? {})) {
        files[rel] = data
      }
      for (const [rel, mode] of Object.entries(overlay.modes ?? {})) {
        modes[rel] = mode
      }
    }
    if ((source.mcps ?? []).length) {
      warnings.push(
        `${source.meta.name} → Pi：Pi 本地包不含 MCP，同步时将自动拆包写入 ~/.pi/agent/mcp.json`,
      )
    }
    if (!Object.hasOwn(files, MANIFEST_FILE)) {
      files[MANIFEST_FILE] = encodeJson({
        name: source.meta.name,
        version: source.meta.version ?? '1.0.0',
        ...(source.meta.description && {
          description: source.meta.description,
        }),
        keywords: ['pi-package'],
        pi: { skills: ['./skills'] },
      })
    }
    return {
      tree: Object.keys(modes).length ? { files, modes } : { files },
      warnings,
    }
  },

  buildInstallPlan({ source, buildMcpStep }) {
    const steps = []
    if (source.skills?.length) {
      const dest = `~/.pi/agent/${PACKAGE_FOLDER}/{{pluginName}}`
      steps.push(
        { type: 'copy-dir' as const, to: dest },
        {
          type: 'register-json-array' as const,
          path: '~/.pi/agent/settings.json',
          key: 'packages',
          value: dest,
        },
      )
    }
    const mcpStep = buildMcpStep()
    if (mcpStep) steps.push(mcpStep)
    return {
      method: 'partial',
      supported: steps.length > 0,
      ...(steps.length === 0 && {
        unsupportedReason: '插件不含 Pi 可用的 Skills 或 MCP 组件',
      }),
      steps,
    }
  },

  discoverPlugin({ files, modes, helpers }) {
    const pkgPaths = Object.keys(files)
      .filter((p) => p === 'package.json' || p.endsWith('/package.json'))
      .sort(
        (a, b) =>
          a.split('/').length - b.split('/').length || a.localeCompare(b),
      )
    const found: Array<Record<string, unknown>> = []
    for (const pkgPath of pkgPaths) {
      const sourcePath =
        pkgPath === 'package.json'
          ? ''
          : pkgPath.slice(0, -'/package.json'.length)
      if (
        found.some(
          (existing) =>
            existing.sourcePath === '' ||
            sourcePath.startsWith(`${String(existing.sourcePath)}/`),
        )
      ) {
        continue
      }
      let pkg: Record<string, unknown>
      try {
        pkg = JSON.parse(helpers.toText(files[pkgPath])) as Record<
          string,
          unknown
        >
      } catch {
        continue
      }
      if (
        !pkg ||
        typeof pkg !== 'object' ||
        !pkg.pi ||
        typeof pkg.pi !== 'object'
      ) {
        continue
      }
      const piSection = pkg.pi as Record<string, unknown>
      const scopedFiles = sourcePath
        ? helpers.subtree(files, sourcePath)
        : files
      const scopedModes = sourcePath
        ? helpers.subtree(modes, sourcePath)
        : modes
      const id = String(pkg.name || sourcePath.split('/').pop() || 'pi-package')
        .replace(/^@[^/]+\//, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
      const skillDirs = Array.isArray(piSection.skills)
        ? (piSection.skills as unknown[])
        : ['./skills']
      const components: SkillResource[] = []
      const normalizedFiles: Record<string, string> = {
        'plugin.json': encodeJson({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: id,
          version: typeof pkg.version === 'string' ? pkg.version : '1.0.0',
          description:
            typeof pkg.description === 'string' ? pkg.description : id,
        }),
      }
      const normalizedModes: Record<string, number> = {}
      for (const rawDir of skillDirs) {
        if (typeof rawDir !== 'string') continue
        const dir = rawDir.replace(/^\.\//, '').replace(/\/$/, '')
        const prefix = dir ? `${dir}/` : ''
        for (const path of Object.keys(scopedFiles)) {
          if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md')) continue
          const skillFolder = path.slice(0, -'/SKILL.md'.length)
          const skillId = skillFolder.split('/').pop()
          if (!skillId) continue
          const subFiles = helpers.subtree(scopedFiles, skillFolder)
          const subModes = helpers.subtree(scopedModes, skillFolder)
          components.push({
            kind: 'skill',
            id: skillId,
            name: skillNameFromMarkdown(
              helpers.toText(subFiles['SKILL.md']),
              skillId,
            ),
            files: subFiles,
            ...(Object.keys(subModes).length && { modes: subModes }),
          })
          for (const [rel, data] of Object.entries(subFiles)) {
            normalizedFiles[`skills/${skillId}/${rel}`] = data
          }
          for (const [rel, mode] of Object.entries(subModes)) {
            normalizedModes[`skills/${skillId}/${rel}`] = mode
          }
        }
      }
      if (!components.length) continue
      found.push({
        kind: 'plugin',
        id,
        name: id,
        format: 'portable',
        files: normalizedFiles,
        ...(Object.keys(normalizedModes).length && { modes: normalizedModes }),
        components,
        sourcePath,
      })
    }
    if (!found.length) return null
    return found.length === 1 ? found[0] : found
  },
})

async function readPlugins({
  target,
  helpers,
}: {
  target: { root: string }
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
    const pkgPath = resolve(root, source)
    try {
      const info = await lstat(pkgPath)
      if (!info.isDirectory()) continue
      const tree = await helpers.readTree(pkgPath)
      const isManaged =
        dirname(pkgPath) === managedRoot &&
        Object.hasOwn(tree.files, OWNERSHIP_FILE)
      const marker = isManaged ? decodeJson(tree.files[OWNERSHIP_FILE]) : {}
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

async function planPlugins({
  target,
  snapshot,
  desired,
  selective,
  warnings,
  helpers,
}: {
  target: { root: string }
  snapshot: { entries: PiEntry[]; state: PiSnapshotState }
  desired: Map<string, PluginResource>
  selective: boolean
  warnings: string[]
  helpers: {
    pathState: (p: string) => Promise<string | null>
    fingerprint: (v: unknown) => string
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

  function removeOldDir(entry: PiEntry) {
    if (!entry.managed) return
    cleanup.set(entry.path, {
      path: entry.path,
      expected: entry.expected,
      beforeFingerprint: helpers.fingerprint({
        files: entry.resource.files,
        modes: entry.resource.modes ?? {},
      }),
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
    const built = buildPiPackageTree(resource)
    if (!built) {
      if (current?.managed) uninstall(current)
      warnings.push(
        `${resource.name} → Pi：插件不含 Skill，跳过 Pi 本地包并由拆包补发其余组件`,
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
    if (current?.path === destPath) {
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

  if (!selective) {
    for (const current of snapshot.entries) {
      if (desiredIds.has(current.resource.id.toLowerCase())) continue
      if (!current.managed) continue
      uninstall(current)
    }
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

export default {
  ...piAdapter,
  readPlugins,
  planPlugins,
}
