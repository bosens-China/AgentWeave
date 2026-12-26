import { buildPiPackageTree, stripOwnership } from '@agentweave/adapters'
import { readPluginSource } from '@agentweave/core'
import type { Candidate, Resource, ScanIssue } from '@agentweave/protocol'
import { sameContent } from '../central/resource.js'
import { actualPath, fingerprint, keyOf } from './files.js'
import { matchesProjectedMcp } from './mcp/mcp-project.js'
import { convertPlugin } from './plugin/plugins.js'
import type { resolveTargets } from './targets.js'
import type { ScanSource } from './index.js'

export async function mergeScanSections(
  selected: Awaited<ReturnType<typeof resolveTargets>>,
  sections: Array<{
    candidates: Candidate[]
    warnings: string[]
    issues: ScanIssue[]
    sources: ScanSource[]
  }>,
) {
  const all: Candidate[] = []
  const physical = new Map<string, Candidate>()
  const targetById = new Map(selected.map((target) => [target.id, target]))
  const formatRank: Record<string, number> = {
    portable: 0,
    codex: 1,
    claude: 2,
    cursor: 3,
    antigravity: 4,
  }
  const dedupOrder = (candidate: Candidate) =>
    candidate.resource.kind === 'plugin'
      ? (formatRank[candidate.resource.format ?? ''] ?? 5)
      : 6

  function isSharedRootAssetPath(rel: string): boolean {
    if (rel.startsWith('.')) return false
    const top = rel.split('/')[0]
    return !['skills', 'agents', 'rules', 'hooks', 'commands'].includes(top)
  }

  const PLATFORM_OPTIONAL_MANIFEST_KEYS = new Set([
    '$schema',
    'skills',
    'license',
    'keywords',
    'category',
    'suggestedPrompts',
    'interface',
  ])

  function manifestsEquivalent(
    expectedBase64: string | undefined,
    actualBase64: string | undefined,
  ): boolean {
    if (expectedBase64 === actualBase64) return true
    if (!expectedBase64 || !actualBase64) return false
    try {
      const expectedObj = JSON.parse(
        Buffer.from(expectedBase64, 'base64').toString('utf8'),
      ) as Record<string, unknown>
      const actualObj = JSON.parse(
        Buffer.from(actualBase64, 'base64').toString('utf8'),
      ) as Record<string, unknown>
      if (expectedObj.name !== actualObj.name) return false
      if (expectedObj.version !== actualObj.version) return false
      const keys = new Set([
        ...Object.keys(expectedObj),
        ...Object.keys(actualObj),
      ])
      for (const key of keys) {
        const inExpected = Object.hasOwn(expectedObj, key)
        const inActual = Object.hasOwn(actualObj, key)
        if (inExpected && inActual) {
          if (fingerprint(expectedObj[key]) !== fingerprint(actualObj[key])) {
            return false
          }
        } else if (!PLATFORM_OPTIONAL_MANIFEST_KEYS.has(key)) {
          return false
        }
      }
      return true
    } catch {
      return false
    }
  }

  function sameCrossPlatformPlugin(
    existing: Candidate,
    candidate: Candidate,
  ): boolean {
    if (
      existing.resource.kind !== 'plugin' ||
      candidate.resource.kind !== 'plugin' ||
      existing.targetId === candidate.targetId
    ) {
      return false
    }
    const candidateTarget = targetById.get(candidate.targetId)
    if (candidate.targetId === 'pi') {
      try {
        const built = buildPiPackageTree(
          { ...existing.resource, kind: 'plugin' },
          readPluginSource,
        )
        return Boolean(
          built &&
          fingerprint(built.tree) ===
            fingerprint(stripOwnership(candidate.resource)),
        )
      } catch {
        return false
      }
    }
    if (!candidateTarget?.plugin) return false
    const warnings: string[] = []
    let expected: {
      files: Record<string, string>
      modes?: Record<string, number>
    }
    try {
      expected = convertPlugin(existing.resource, candidateTarget, warnings)
    } catch {
      return false
    }
    if (warnings.length > 0) return false
    const existingFiles = existing.resource.files ?? {}
    const existingModes = existing.resource.modes ?? {}
    const candidateFiles = candidate.resource.files ?? {}
    const candidateModes = candidate.resource.modes ?? {}

    // Augment expected with verbatim-identical shared non-platform root assets
    // (such as LICENSE or README.md) copied identically onto both targets.
    const augmentedFiles: Record<string, string> = { ...expected.files }
    const augmentedModes: Record<string, number> = { ...(expected.modes ?? {}) }
    for (const [rel, data] of Object.entries(candidateFiles)) {
      if (Object.hasOwn(augmentedFiles, rel)) continue
      if (
        isSharedRootAssetPath(rel) &&
        Object.hasOwn(existingFiles, rel) &&
        existingFiles[rel] === data &&
        (existingModes[rel] ?? 0) === (candidateModes[rel] ?? 0)
      ) {
        augmentedFiles[rel] = data
        if (candidateModes[rel] !== undefined) {
          augmentedModes[rel] = candidateModes[rel]
        }
      }
    }

    // Do not merge if `existing` carries platform-specific extras (hooks, commands,
    // scoped rules, or unmatched files) that were dropped when converting to `candidate`.
    for (const rel of Object.keys(existingFiles)) {
      if (
        rel.startsWith('hooks/') ||
        rel === 'hooks.json' ||
        rel.startsWith('commands/') ||
        (rel.startsWith('rules/') &&
          !Object.keys(augmentedFiles).some((k) => k.startsWith('rules/')))
      ) {
        return false
      }
    }

    const manifestPath =
      candidateTarget.plugin.kind === 'custom'
        ? (candidateTarget.plugin.spec.manifestPath ?? 'plugin.json')
        : candidateTarget.plugin.kind === 'claude'
          ? '.claude-plugin/plugin.json'
          : candidateTarget.plugin.kind === 'cursor'
            ? '.cursor-plugin/plugin.json'
            : 'plugin.json'

    if (
      !manifestsEquivalent(
        augmentedFiles[manifestPath],
        candidateFiles[manifestPath],
      )
    ) {
      return false
    }

    const { [manifestPath]: _expectedManifest, ...expectedRest } =
      augmentedFiles
    const { [manifestPath]: _candidateManifest, ...candidateRest } =
      candidateFiles
    return (
      fingerprint([expectedRest, augmentedModes]) ===
      fingerprint([candidateRest, candidateModes])
    )
  }

  const flatItems = sections
    .flatMap((section) => {
      const sourceMap = new Map(section.sources.map((s) => [s.id, s]))
      return section.candidates.map((candidate) => ({
        candidate,
        source: sourceMap.get(candidate.id)!,
      }))
    })
    .sort((a, b) => dedupOrder(a.candidate) - dedupOrder(b.candidate))

  for (const { candidate, source } of flatItems) {
    const path = await actualPath(source.path)
    const { tags, ...payload } = candidate.resource
    // An MCP configuration can contain several services. Different native
    // interpretations and protected installs retain separate identities.
    const content =
      payload.kind === 'skill'
        ? (source.physicalHash ??
          fingerprint({ files: payload.files, modes: payload.modes ?? {} }))
        : [payload, candidate.managedBy ?? candidate.builtin ?? false]
    const id = fingerprint([path, content])
    source.id = id
    const previous =
      physical.get(id) ??
      (!candidate.builtin && !candidate.managedBy
        ? all.find(
            (existing) =>
              !existing.builtin &&
              !existing.managedBy &&
              !existing.readers?.includes(candidate.targetId) &&
              existing.resource.kind === candidate.resource.kind &&
              existing.resource.id.normalize('NFC').toLowerCase() ===
                candidate.resource.id.normalize('NFC').toLowerCase() &&
              (sameContent(existing.resource, candidate.resource) ||
                sameCrossPlatformPlugin(existing, candidate)),
          )
        : undefined)
    if (previous) {
      source.id = previous.id
      if (!previous.readers!.includes(candidate.targetId)) {
        previous.readers!.push(candidate.targetId)
        previous.resource.tags = [
          ...new Set([...(previous.resource.tags ?? []), ...(tags ?? [])]),
        ]
      }
    } else {
      Object.assign(candidate, {
        id,
        physicalPath: path,
        readers: [candidate.targetId],
      })
      physical.set(id, candidate)
      all.push(candidate)
    }
  }
  const order = { plugin: 0, instructions: 1, mcp: 2, skill: 3 }
  const components = new Map<
    string,
    { plugin: Candidate; resource: Resource }[]
  >()
  const alternatives = new Map<
    string,
    { ids: Set<string>; labels: Set<string> }
  >()
  function conflict(left: Candidate, right: Candidate, component?: Resource) {
    const related = alternatives.get(left.id) ?? {
      ids: new Set<string>(),
      labels: new Set<string>(),
    }
    related.ids.add(right.id)
    const label = component
      ? `${right.resource.name}（${component.kind === 'skill' ? 'Skill' : 'MCP'}「${component.id}」）`
      : right.resource.name
    related.labels.add(label)
    alternatives.set(left.id, related)
  }
  function stripPlatformOnlySkillFiles(resource: Resource): Resource {
    if (resource.kind !== 'skill' || !resource.files) return resource
    if (!Object.hasOwn(resource.files, 'agents/openai.yaml')) return resource
    const { 'agents/openai.yaml': _codexMeta, ...files } = resource.files
    const modes = resource.modes ? { ...resource.modes } : undefined
    if (modes) delete modes['agents/openai.yaml']
    return {
      ...resource,
      files,
      ...(modes && Object.keys(modes).length
        ? { modes }
        : { modes: undefined }),
    }
  }

  function sameComponentContent(left: Resource, right: Resource): boolean {
    if (sameContent(left, right)) return true
    if (left.kind === 'skill' && right.kind === 'skill') {
      return sameContent(
        stripPlatformOnlySkillFiles(left),
        stripPlatformOnlySkillFiles(right),
      )
    }
    return false
  }

  for (const plugin of all) {
    for (const resource of plugin.resource.components ?? []) {
      if (resource.kind !== 'skill' && resource.kind !== 'mcp') continue
      const key = keyOf(resource)
      const owners = components.get(key) ?? []
      for (const other of owners) {
        if (
          other.plugin.id === plugin.id ||
          sameComponentContent(other.resource, resource)
        )
          continue
        conflict(plugin, other.plugin, resource)
        conflict(other.plugin, plugin, resource)
      }
      owners.push({ plugin, resource })
      components.set(key, owners)
    }
  }
  const annotated = all.map((candidate) => {
    const owners = components.get(keyOf(candidate.resource)) ?? []
    const readerIds = candidate.readers?.length
      ? candidate.readers
      : [candidate.targetId]
    const bundledBy: string[] = []
    for (const owner of owners) {
      if (
        sameComponentContent(owner.resource, candidate.resource) ||
        matchesProjectedMcp(
          owner.resource,
          candidate.resource,
          readerIds,
          (id) => targetById.get(id),
        )
      )
        bundledBy.push(owner.plugin.id)
      else {
        conflict(candidate, owner.plugin)
        conflict(owner.plugin, candidate)
      }
    }
    return bundledBy.length ? { ...candidate, bundledBy } : candidate
  })
  return {
    candidates: annotated
      .map((item) => {
        const others = alternatives.get(item.id)
        return others
          ? {
              ...item,
              componentConflict: [...others.labels],
              componentAlternatives: [...others.ids],
            }
          : item
      })
      .sort(
        (first, second) =>
          order[first.resource.kind] - order[second.resource.kind],
      ),
    targets: selected,
    warnings: [...new Set(sections.flatMap((section) => section.warnings))],
    issues: sections.flatMap((section) => section.issues),
    sources: sections.flatMap((section) => section.sources),
  }
}
