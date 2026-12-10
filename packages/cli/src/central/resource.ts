import {
  compareVersions,
  type Candidate,
  type ComparedCandidate,
  type PluginFormat,
  type RepositoryComparison,
  type Resource,
  type ResourceKind,
  type Selection,
} from '@agentweave/protocol'
import {
  object,
  fingerprint,
  sortedObject,
  validFilePath,
  validResourceId,
} from '../adapters/files.js'
import {
  comparableMcpConfig,
  normalizeMcpConfig,
} from '../adapters/mcp/mcp-format.js'
import { comparePluginsForRepository } from './plugin-compare.js'
import { resourceMetadata } from './resource-description.js'

const kinds = ['skill', 'mcp', 'instructions', 'plugin']
const formats = [
  'codex',
  'portable',
  'claude',
  'cursor',
  'antigravity',
  'pi',
  'copilot',
]

export function resourceKey(resource: Pick<Resource, 'kind' | 'id'>) {
  return `${resource.kind}:${resource.id}`
}

export function normalizeResource(value: unknown): Resource {
  if (
    !object(value) ||
    typeof value.kind !== 'string' ||
    !kinds.includes(value.kind) ||
    !validResourceId(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    /[\x00-\x1f]/u.test(value.name)
  )
    throw new Error('资源需要有效的类型、标识和名称')
  const resource: Resource = {
    kind: value.kind as ResourceKind,
    id: value.id,
    name: value.name.trim(),
  }
  if (value.tags !== undefined) {
    if (
      !Array.isArray(value.tags) ||
      !value.tags.every(
        (tag) => typeof tag === 'string' && tag.trim().length > 0,
      )
    )
      throw new Error('资源标签必须是非空字符串')
    if (value.tags.length) resource.tags = [...new Set(value.tags)].sort()
  }
  if (['skill', 'plugin'].includes(value.kind)) {
    if (
      !value.files ||
      typeof value.files !== 'object' ||
      Array.isArray(value.files)
    )
      throw new Error('资源需要文件内容')
    const paths = new Set<string>()
    const pathsByForm = new Map<string, string>()
    const files = Object.entries(value.files).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )
    resource.files = Object.fromEntries(
      files.map(([path, bytes]) => {
        const normalized = path.normalize('NFC').toLowerCase()
        if (
          !validFilePath(path) ||
          paths.has(normalized) ||
          typeof bytes !== 'string' ||
          Buffer.from(bytes, 'base64').toString('base64') !== bytes
        )
          throw new Error(`资源包含无效或重复的文件路径：${path}`)
        const parts = path.split('/')
        for (let index = 1; index < parts.length; index += 1) {
          const directory = parts.slice(0, index).join('/')
          const form = directory.normalize('NFC').toLowerCase()
          if (pathsByForm.has(form) && pathsByForm.get(form) !== directory)
            throw new Error(
              `资源中的目录仅大小写或 Unicode 形式不同：${directory}`,
            )
          pathsByForm.set(form, directory)
        }
        paths.add(normalized)
        return [path, bytes]
      }),
    )
    for (const path of paths) {
      const parts = path.split('/')
      if (
        parts
          .slice(0, -1)
          .some((_, index) => paths.has(parts.slice(0, index + 1).join('/')))
      )
        throw new Error(`资源文件与目录重名：${path}`)
    }
    if (value.modes !== undefined) {
      if (
        !value.modes ||
        typeof value.modes !== 'object' ||
        Array.isArray(value.modes)
      )
        throw new Error('资源含有无法识别的文件权限')
      const modes = Object.entries(value.modes)
      if (
        modes.some(
          ([path, mode]) =>
            mode !== 0o755 || !Object.hasOwn(resource.files ?? {}, path),
        )
      )
        throw new Error('资源含有无法识别的文件权限')
      if (modes.length)
        resource.modes = Object.fromEntries(modes) as Record<string, number>
    }
  }
  if (
    value.kind === 'skill' &&
    !Object.hasOwn(resource.files ?? {}, 'SKILL.md')
  )
    throw new Error('Skill 必须包含 SKILL.md')
  if (value.kind === 'mcp') resource.config = normalizeMcpConfig(value.config)
  if (value.kind === 'instructions') {
    if (typeof value.text !== 'string') throw new Error('全局指令必须提供文本')
    resource.text = value.text
  }
  if (value.kind === 'plugin') {
    if (
      typeof value.sourceFormat === 'string' &&
      formats.includes(value.sourceFormat)
    )
      resource.sourceFormat = value.sourceFormat as PluginFormat
    if (typeof value.format === 'string' && formats.includes(value.format))
      resource.format = value.format as PluginFormat
    if (value.unsupported !== undefined) {
      if (
        !Array.isArray(value.unsupported) ||
        !value.unsupported.every((item) => typeof item === 'string')
      )
        throw new Error('无法识别插件的转换提示')
      if (value.unsupported.length)
        resource.unsupported = [...new Set(value.unsupported)].sort()
    }
    const components = value.components ?? []
    if (
      !Array.isArray(components) ||
      components.some((component) => component?.kind === 'plugin')
    )
      throw new Error('插件组件格式无效')
    resource.components = components.map(normalizeResource)
  }
  return resource
}

export function mcpConfigForComparison(config: Resource['config']) {
  try {
    return comparableMcpConfig(config)
  } catch {
    // Older repositories can contain MCP settings rejected by the current validator.
    return config
  }
}

function contentOf({ id, tags, components, ...value }: Resource): unknown {
  if (value.kind === 'mcp') value.config = mcpConfigForComparison(value.config)
  return sortedObject(
    components
      ? {
          ...value,
          components: [...components]
            .sort((a, b) => resourceKey(a).localeCompare(resourceKey(b)))
            .map(contentOf),
        }
      : value,
  )
}

export function sameContent(left: Resource, right: Resource) {
  return JSON.stringify(contentOf(left)) === JSON.stringify(contentOf(right))
}

function mcpFields(resource: Resource) {
  return Object.fromEntries(
    Object.entries(mcpConfigForComparison(resource.config) ?? {}).map(
      ([field, value]) => [field, fingerprint(value)],
    ),
  )
}

export function matching(resources: Resource[], candidate: Resource) {
  const id = candidate.id.normalize('NFC').toLowerCase()
  const name = candidate.name.normalize('NFC').toLowerCase()
  const matches = resources.filter(
    (resource) =>
      resource.kind === candidate.kind &&
      (resource.id.normalize('NFC').toLowerCase() === id ||
        resource.name.normalize('NFC').toLowerCase() === name),
  )
  if (matches.length > 1)
    throw new Error(`「${candidate.name}」的名称和标识分别匹配到不同资源`)
  return matches[0]
}

export function normalizeCandidates(candidates: Candidate[]): Candidate[] {
  if (!Array.isArray(candidates)) throw new Error('待导入项目格式无效')
  const ids = new Set()
  return candidates.map((item) => {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id))
      throw new Error('待导入项目包含无效或重复的标识')
    ids.add(item.id)
    return { ...item, resource: normalizeResource(item.resource) }
  })
}

function mcpEnvRecord(resource: Resource): Record<string, string> {
  if (resource.kind !== 'mcp' || !resource.config) return {}
  const env = resource.config.env
  if (!env || typeof env !== 'object' || Array.isArray(env)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function buildRepositoryComparison(
  localResource: Resource,
  localVersion: string | undefined,
  repoResource: Resource,
): RepositoryComparison {
  const repoMeta = resourceMetadata(repoResource)
  const repoVersion = repoMeta.version
  let versionRelation: RepositoryComparison['versionRelation'] = 'unknown'
  const directCmp = compareVersions(localVersion, repoVersion)
  if (directCmp !== null) {
    versionRelation =
      directCmp > 0 ? 'local-newer' : directCmp < 0 ? 'repo-newer' : 'same'
  }

  let envVersionDifferences: RepositoryComparison['envVersionDifferences']
  if (localResource.kind === 'mcp' && repoResource.kind === 'mcp') {
    const localEnv = mcpEnvRecord(localResource)
    const repoEnv = mcpEnvRecord(repoResource)
    const keys = [
      ...new Set([...Object.keys(localEnv), ...Object.keys(repoEnv)]),
    ].filter((key) => /version/i.test(key) && localEnv[key] !== repoEnv[key])
    if (keys.length) {
      envVersionDifferences = keys.map((key) => ({
        key,
        ...(localEnv[key] !== undefined && { local: localEnv[key] }),
        ...(repoEnv[key] !== undefined && { repository: repoEnv[key] }),
      }))
      if (versionRelation === 'unknown') {
        const cmps = envVersionDifferences
          .map((diff) => compareVersions(diff.local, diff.repository))
          .filter((cmp): cmp is -1 | 0 | 1 => cmp !== null && cmp !== 0)
        if (cmps.length > 0 && cmps.every((cmp) => cmp > 0)) {
          versionRelation = 'local-newer'
        } else if (cmps.length > 0 && cmps.every((cmp) => cmp < 0)) {
          versionRelation = 'repo-newer'
        }
      }
    }
  }

  const pluginDifference =
    localResource.kind === 'plugin' && repoResource.kind === 'plugin'
      ? comparePluginsForRepository(
          localResource,
          repoResource,
          sameContent,
          resourceKey,
        )
      : undefined

  return {
    ...(repoVersion && { version: repoVersion }),
    versionRelation,
    ...(envVersionDifferences && { envVersionDifferences }),
    ...(pluginDifference && { pluginDifference }),
  }
}

export function compared(
  candidates: Candidate[],
  resources: Resource[],
): { candidates: ComparedCandidate[] } {
  return {
    candidates: candidates.map((candidate) => {
      const already = matching(resources, candidate.resource)
      let status: ComparedCandidate['status'] = 'new'
      if (already)
        status = sameContent(already, candidate.resource) ? 'same' : 'conflict'
      else if (
        candidates.some(
          (other) =>
            other !== candidate &&
            matching([other.resource], candidate.resource) &&
            !sameContent(other.resource, candidate.resource),
        )
      )
        status = 'conflict'
      const fields =
        candidate.resource.kind === 'mcp'
          ? mcpFields(candidate.resource)
          : undefined
      const repository =
        fields && already && status === 'conflict'
          ? mcpFields(already)
          : undefined
      const meta = resourceMetadata(candidate.resource)
      const repositoryComparison =
        already && status === 'conflict'
          ? buildRepositoryComparison(candidate.resource, meta.version, already)
          : undefined
      return {
        ...candidate,
        status,
        contentHash: fingerprint(contentOf(candidate.resource)),
        ...meta,
        ...(fields && {
          mcpComparison: {
            fields,
            ...(repository && {
              repositoryDifferences: [
                ...new Set([
                  ...Object.keys(fields),
                  ...Object.keys(repository),
                ]),
              ].filter((field) => fields[field] !== repository[field]),
            }),
          },
        }),
        ...(already &&
          status === 'conflict' && {
            conflictWithRepository: true,
            repositoryComparison,
          }),
      }
    }),
  }
}

export function upsert(
  resources: Resource[],
  candidate: Resource,
  replace: boolean,
) {
  const existing = matching(resources, candidate)
  if (!existing) {
    resources.push(candidate)
    return candidate
  }
  const same = sameContent(existing, candidate)
  if (!same && !replace)
    throw new Error(
      `「${candidate.name}」与中央仓库资源重名，请选择要保留的版本`,
    )
  let tags = candidate.tags
  if (same)
    tags = [...new Set([...(existing.tags ?? []), ...(tags ?? [])])].sort()
  const stored = { ...candidate, id: existing.id }
  if (tags?.length) stored.tags = tags
  resources[resources.indexOf(existing)] = stored
  return stored
}

export function resolveCandidateById<T extends { id: string }>(
  items: Iterable<T>,
  rawId: unknown,
): T {
  const id = typeof rawId === 'string' ? rawId.trim() : ''
  if (!id) throw new Error('所选资源已失效，请重新扫描')
  const list = [...items]
  const exact = list.find((item) => item.id === id)
  if (exact) return exact
  if (id.length >= 6) {
    const matches = list.filter((item) => item.id.startsWith(id))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      throw new Error(`标识前缀「${id}」匹配到多个资源，请提供更长前缀`)
    }
  }
  throw new Error('所选资源已失效，请重新扫描')
}

export function importSelected(
  resources: Resource[],
  candidates: Candidate[],
  selections: Selection[],
) {
  if (!Array.isArray(selections)) throw new Error('请选择要导入的资源')
  const selected: { id: string; resource: Resource; replace: boolean }[] = []
  for (const choice of selections) {
    const item = resolveCandidateById(candidates, choice?.id)
    const resource = { ...item.resource }
    if (item.targetId)
      resource.tags = [
        ...new Set([...(resource.tags ?? []), item.targetId]),
      ].sort()
    if (
      selected.some(
        (entry) =>
          matching([entry.resource], resource) &&
          !sameContent(entry.resource, resource),
      )
    ) {
      throw new Error(`「${resource.name}」有多个版本，请保留其中一个`)
    }
    selected.push({ id: item.id, resource, replace: choice.replace === true })
  }
  return selected.map((item) => ({
    id: item.id,
    resource: upsert(resources, item.resource, item.replace),
  }))
}
