import { AGENTWEAVE_CONFIG_FILES } from '@agentweave/core'
import type {
  ExternalMcpVariant,
  ExternalPluginSpec,
  PluginFormat,
  Resource,
} from '@agentweave/protocol'
import type { Tree } from '../../adapters/types.js'
import { errorMessage } from '../../errors.js'
import { posix } from 'node:path'
import { validFilePath, validResourceId } from '../../adapters/files.js'
import { decodeServer } from '../../adapters/mcp/mcp-format.js'
import { skillName, utf8Text } from '../validation.js'

export { discoverResources, readPlugin } from './plugin-discover.js'

export const nativeManifests = {
  codex: ['.codex-plugin/plugin.json'],
  claude: ['.claude-plugin/plugin.json'],
  cursor: ['.cursor-plugin/plugin.json'],
  antigravity: ['plugin.json', '.antigravity-plugin/plugin.json'],
}
export const nativeManifestPaths = Object.values(nativeManifests).flat()
const nativeDotManifests = nativeManifestPaths.filter(
  (p) => p !== 'plugin.json',
)
const portableSchema =
  /^https:\/\/agent-plugins\.org\/schemas\/[^/]+\/plugin\.schema\.json$/

export function toText(content: string) {
  return Buffer.from(content, 'base64')
    .toString('utf8')
    .replace(/^\uFEFF/, '')
}

function objectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function jsonAt(files: Tree['files'], path: string) {
  if (!Object.hasOwn(files, path)) return null
  try {
    const value: unknown = JSON.parse(
      utf8Text(Buffer.from(files[path], 'base64')).replace(/^\uFEFF/, ''),
    )
    if (!objectRecord(value)) throw new Error()
    return value
  } catch {
    throw new Error(`${path} 必须是有效的 UTF-8 JSON 对象`)
  }
}

export function subtree<T>(
  entries: Record<string, T> | undefined,
  directory: string,
): Record<string, T> {
  const prefix = directory ? `${directory}/` : ''
  return Object.fromEntries(
    Object.entries(entries ?? {})
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, content]) => [path.slice(prefix.length), content]),
  )
}

function portablePath(path: unknown) {
  if (typeof path !== 'string') throw new Error('插件路径必须是相对路径')
  const normalized = path.replace(/^\.\//u, '').replace(/\/$/u, '')
  if (!validFilePath(normalized))
    throw new Error(`插件路径必须位于包内：${path}`)
  return normalized
}

export function skillFromFiles(
  files: Tree['files'],
  modes: Record<string, number>,
  id: string,
): Resource | null {
  if (!Object.hasOwn(files, 'SKILL.md')) return null
  if (!validResourceId(id)) throw new Error(`无效的 Skill 目录名：${id}`)
  const name = skillName(toText(files['SKILL.md']), id)
  const skill: Resource = { kind: 'skill', id, name, files }
  if (Object.keys(modes).length) skill.modes = modes
  return skill
}

export function findSkills(
  files: Tree['files'],
  modes: Record<string, number>,
  directory: string,
) {
  const found: { directory: string; resource: Resource }[] = []
  const prefix = directory ? `${directory}/` : ''
  const paths = Object.keys(files).sort(
    (left, right) => left.split('/').length - right.split('/').length,
  )
  for (const path of paths) {
    if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md')) continue
    const parent = posix.dirname(path)
    if (found.some(({ directory }) => parent.startsWith(`${directory}/`)))
      continue
    const resource = skillFromFiles(
      subtree(files, parent),
      subtree(modes, parent),
      posix.basename(parent),
    )
    if (resource) found.push({ directory: parent, resource })
  }
  return found
}

export function mcpResources(
  document: Record<string, unknown>,
  format?: PluginFormat | ExternalMcpVariant,
  onInvalid?: (message: string) => void,
  sectionKey?: string,
): Resource[] {
  const servers =
    sectionKey && Object.hasOwn(document, sectionKey)
      ? document[sectionKey]
      : Object.hasOwn(document, 'mcpServers')
        ? document.mcpServers
        : Object.hasOwn(document, 'mcp_servers')
          ? document.mcp_servers
          : document
  if (!objectRecord(servers)) throw new Error('MCP 配置必须包含服务器对象')
  const resources: Resource[] = []
  for (const [id, value] of Object.entries(servers)) {
    try {
      if (!validResourceId(id) || !objectRecord(value))
        throw new Error('需要有效的名称和配置对象')
      const config = decodeServer(value, {
        id:
          format === 'portable' || format === 'standard' ? '' : (format ?? ''),
        name: 'MCP',
        mcp: { variant: format ?? 'portable' },
      })
      resources.push({ kind: 'mcp', id, name: id, config })
    } catch (error) {
      onInvalid?.(`MCP「${id}」：${errorMessage(error)}`)
    }
  }
  return resources
}

function pluginMcp(
  files: Tree['files'],
  declaration: unknown,
  format: PluginFormat,
  validate: boolean,
  required: boolean,
) {
  const entries = Array.isArray(declaration) ? declaration : [declaration]
  return entries.flatMap((entry) => {
    const path = typeof entry === 'string' ? portablePath(entry) : undefined
    const document = path ? jsonAt(files, path) : entry
    if (!objectRecord(document)) {
      if (validate && required)
        throw new Error(
          path
            ? `找不到插件声明的 MCP 文件 ${path}`
            : '插件 mcpServers 必须是 JSON 对象或相对路径',
        )
      return []
    }
    return mcpResources(
      document,
      format,
      validate
        ? (message) => {
            throw new Error(path ? `${path}：${message}` : message)
          }
        : undefined,
    )
  })
}

function readManifest(
  files: Tree['files'],
  preferredFormat?: PluginFormat,
  extraPrivateDirs?: ReadonlySet<string>,
): { manifest: Record<string, unknown>; format: PluginFormat } | null {
  const root = jsonAt(files, 'plugin.json')
  if (typeof root?.$schema === 'string' && portableSchema.test(root.$schema))
    return { manifest: root, format: 'portable' }
  const has = (path: string) => Object.hasOwn(files, path)
  const hasAgentWeaveConfig = AGENTWEAVE_CONFIG_FILES.some(has)
  const hasNativeDotManifest = nativeDotManifests.some(has)
  const hasNativeAntigravityMarker =
    has('mcp_config.json') || has('rules/AGENTS.md')
  const filePaths = Object.keys(files)
  const hasStandardMarker = filePaths.some((path) => {
    if (
      path === 'mcp.json' ||
      path.startsWith('agents/') ||
      (path.startsWith('rules/') && path !== 'rules/AGENTS.md') ||
      /^\.(codex|claude|cursor|antigravity|pi)\//.test(path)
    )
      return true
    if (path === 'hooks.json') {
      try {
        return objectRecord(jsonAt(files, path)?.hooks)
      } catch {
        return false
      }
    }
    return Boolean(
      extraPrivateDirs?.size &&
      path.includes('/') &&
      extraPrivateDirs.has(path.split('/')[0]),
    )
  })
  const hasSkills = filePaths.some((path) => path.startsWith('skills/'))
  if (
    (!preferredFormat || preferredFormat === 'portable') &&
    root &&
    validResourceId(root.name) &&
    (hasAgentWeaveConfig ||
      (!hasNativeDotManifest &&
        (hasStandardMarker || (hasSkills && !hasNativeAntigravityMarker))))
  )
    return { manifest: root, format: 'portable' }
  const formats = preferredFormat
    ? [preferredFormat]
    : (Object.keys(nativeManifests) as (keyof typeof nativeManifests)[])
  for (const format of formats) {
    if (format === 'portable') continue
    for (const path of nativeManifests[format]) {
      // Avoid swallowing arbitrary root plugin.json files belonging to external adapters.
      if (
        format === 'antigravity' &&
        path === 'plugin.json' &&
        !preferredFormat &&
        !hasNativeAntigravityMarker &&
        !hasSkills
      )
        continue
      const manifest = jsonAt(files, path)
      if (manifest) return { manifest, format }
    }
  }
  if (preferredFormat === 'antigravity' && root && validResourceId(root.name))
    return { manifest: root, format: 'antigravity' }
  return null
}

function unsupportedComponents(
  files: Tree['files'],
  manifest: Record<string, unknown>,
  extension: Record<string, unknown>,
) {
  const paths = Object.keys(files)
  const kinds = [
    'hooks',
    'apps',
    'agents',
    'rules',
    'commands',
    'lspServers',
    'outputStyles',
    'monitors',
  ]
  const defaults: Record<string, string> = {
    hooks: 'hooks.json',
    apps: '.app.json',
    lspServers: '.lsp.json',
  }
  return kinds.filter(
    (kind) =>
      manifest[kind] ||
      extension[kind] ||
      paths.some(
        (path) => path === defaults[kind] || path.startsWith(`${kind}/`),
      ),
  )
}

export class MissingPluginSkillsError extends Error {}

export function pluginFromFiles(
  files: Tree['files'],
  modes: Record<string, number> = {},
  expectedFormat?: PluginFormat,
  validate = false,
  extraPrivateDirs?: ReadonlySet<string>,
): Resource | null {
  const result = readManifest(files, expectedFormat, extraPrivateDirs)
  if (!result) return null
  const { manifest, format } = result
  if (!validResourceId(manifest.name))
    throw new Error('插件清单需要有效的 name')
  const extension =
    format === 'portable'
      ? objectRecord(manifest.extensions) &&
        objectRecord(manifest.extensions['com.openai'])
        ? manifest.extensions['com.openai']
        : (jsonAt(files, nativeManifests.codex[0]) ?? {})
      : manifest
  const declarations =
    format === 'portable' || manifest.skills === undefined
      ? ['skills']
      : manifest.skills
  const skillPaths = Array.isArray(declarations) ? declarations : [declarations]
  const components = new Map<string, Resource>()
  for (const value of skillPaths) {
    const path = portablePath(value)
    const scoped = subtree(files, path)
    const scopedModes = subtree(modes, path)
    const single = skillFromFiles(scoped, scopedModes, posix.basename(path))
    const skills = single
      ? [{ directory: '', resource: single }]
      : findSkills(scoped, scopedModes, '')
    if (
      validate &&
      Object.hasOwn(manifest, 'skills') &&
      format !== 'portable' &&
      !skills.length
    )
      throw new MissingPluginSkillsError(
        `插件声明的 Skills 路径 ${path} 下未找到 SKILL.md`,
      )
    for (const { directory, resource } of skills) {
      components.set(
        `skill:${resource.id}`,
        validate
          ? { ...resource, sourcePath: posix.join(path, directory, 'SKILL.md') }
          : resource,
      )
    }
  }
  const mcp =
    format === 'portable'
      ? 'mcp.json'
      : format === 'antigravity'
        ? (manifest.mcpServers ?? 'mcp_config.json')
        : (manifest.mcpServers ??
          (format === 'cursor' ? ['.mcp.json', 'mcp.json'] : '.mcp.json'))
  for (const server of pluginMcp(
    files,
    mcp,
    format,
    validate,
    format !== 'portable' && Object.hasOwn(manifest, 'mcpServers'),
  ))
    components.set(`mcp:${server.id}`, server)
  return {
    kind: 'plugin',
    id: manifest.name,
    name: manifest.name,
    format,
    files,
    components: [...components.values()],
    unsupported: unsupportedComponents(files, manifest, extension),
    ...(Object.keys(modes).length ? { modes } : {}),
  }
}

export function pluginFromFilesWithSpec(
  files: Tree['files'],
  modes: Record<string, number> = {},
  spec: ExternalPluginSpec,
  validate = false,
): Resource | null {
  const manifest = jsonAt(files, spec.manifestPath ?? 'plugin.json')
  if (!manifest) return null
  if (!validResourceId(manifest.name))
    throw new Error('插件清单需要有效的 name')
  const components = new Map<string, Resource>()
  for (const { directory, resource } of findSkills(files, modes, 'skills')) {
    const sourcePath = posix.join('skills', directory, 'SKILL.md')
    components.set(
      `skill:${resource.id}`,
      validate ? { ...resource, sourcePath } : resource,
    )
  }
  const mcpFormat: PluginFormat =
    spec.mcpVariant && Object.hasOwn(nativeManifests, spec.mcpVariant)
      ? (spec.mcpVariant as PluginFormat)
      : 'portable'
  for (const server of pluginMcp(
    files,
    spec.mcpPath ?? 'mcp.json',
    mcpFormat,
    validate,
    false,
  ))
    components.set(`mcp:${server.id}`, server)
  return {
    kind: 'plugin',
    id: manifest.name,
    name: manifest.name,
    format: 'portable',
    files,
    components: [...components.values()],
    unsupported: unsupportedComponents(files, manifest, manifest),
    ...(Object.keys(modes).length ? { modes } : {}),
  }
}
