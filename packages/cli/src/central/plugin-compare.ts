import {
  compareVersions,
  type RepositoryComparison,
  type Resource,
} from '@agentweave/protocol'
import { resourceMetadata } from './resource-description.js'

function stripPlatformOnlySkillFiles(resource: Resource): Resource {
  if (resource.kind !== 'skill' || !resource.files) return resource
  if (!Object.hasOwn(resource.files, 'agents/openai.yaml')) return resource
  const { 'agents/openai.yaml': _codexMeta, ...files } = resource.files
  const modes = resource.modes ? { ...resource.modes } : undefined
  if (modes) delete modes['agents/openai.yaml']
  return {
    ...resource,
    files,
    ...(modes && Object.keys(modes).length ? { modes } : { modes: undefined }),
  }
}

function classifyNonCorePath(path: string): string | null {
  if (path === 'hooks.json' || path.startsWith('hooks/')) return 'hooks'
  if (path.startsWith('commands/')) return 'commands'
  if (path.startsWith('rules/')) return 'rules'
  if (path.startsWith('agents/')) return 'agents'
  if (
    path === 'plugin.json' ||
    path === '.app.json' ||
    path === '.lsp.json' ||
    /^\.(?:codex|claude|cursor|antigravity)-plugin\//.test(path) ||
    /^\.[a-z0-9][a-z0-9_-]*\//.test(path)
  ) {
    return '平台配置'
  }
  if (
    path.startsWith('skills/') ||
    path === 'mcp.json' ||
    path === '.mcp.json' ||
    path === 'mcp_config.json'
  ) {
    return null
  }
  return '附属文件'
}

export function comparePluginsForRepository(
  localResource: Resource,
  repoResource: Resource,
  sameContent: (left: Resource, right: Resource) => boolean,
  resourceKey: (resource: Pick<Resource, 'kind' | 'id'>) => string,
): NonNullable<RepositoryComparison['pluginDifference']> {
  const coreAreas = new Set<string>()
  const nonCoreAreas = new Set<string>()

  const coreOf = (resource: Resource) => {
    const map = new Map<string, Resource>()
    for (const component of resource.components ?? []) {
      if (component.kind !== 'skill' && component.kind !== 'mcp') continue
      map.set(resourceKey(component), component)
    }
    return map
  }

  const localCore = coreOf(localResource)
  const repoCore = coreOf(repoResource)
  for (const key of new Set([...localCore.keys(), ...repoCore.keys()])) {
    const left = localCore.get(key)
    const right = repoCore.get(key)
    const kind = left?.kind ?? right?.kind
    const label = kind === 'skill' ? 'Skills' : 'MCP'
    if (!left || !right) {
      coreAreas.add(label)
      continue
    }
    const equal =
      kind === 'skill'
        ? sameContent(
            stripPlatformOnlySkillFiles(left),
            stripPlatformOnlySkillFiles(right),
          )
        : sameContent(left, right)
    if (!equal) coreAreas.add(label)
  }

  const localFiles = localResource.files ?? {}
  const repoFiles = repoResource.files ?? {}
  const localModes = localResource.modes ?? {}
  const repoModes = repoResource.modes ?? {}
  for (const path of new Set([
    ...Object.keys(localFiles),
    ...Object.keys(repoFiles),
  ])) {
    if (
      localFiles[path] === repoFiles[path] &&
      (localModes[path] ?? 0) === (repoModes[path] ?? 0)
    ) {
      continue
    }
    const area = classifyNonCorePath(path)
    if (area) nonCoreAreas.add(area)
  }

  if (localResource.format !== repoResource.format) {
    nonCoreAreas.add('平台配置')
  }
  const localUnsupported = new Set(localResource.unsupported ?? [])
  const repoUnsupported = new Set(repoResource.unsupported ?? [])
  for (const kind of new Set([...localUnsupported, ...repoUnsupported])) {
    if (localUnsupported.has(kind) !== repoUnsupported.has(kind)) {
      nonCoreAreas.add(kind)
    }
  }

  const areas = [...coreAreas, ...nonCoreAreas]
  return {
    nonCoreOnly: coreAreas.size === 0,
    areas: areas.length ? areas : ['插件文件'],
  }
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

export function buildRepositoryComparison(
  localResource: Resource,
  localVersion: string | undefined,
  repoResource: Resource,
  sameContent: (left: Resource, right: Resource) => boolean,
  resourceKey: (resource: Pick<Resource, 'kind' | 'id'>) => string,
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
