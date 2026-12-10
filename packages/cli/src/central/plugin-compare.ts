import type { RepositoryComparison, Resource } from '@agentweave/protocol'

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
