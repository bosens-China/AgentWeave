import type {
  Candidate,
  GithubSource,
  GithubSourceOptions,
  GithubUpdatePreview,
  Resource,
  Selection,
} from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import {
  importSelected,
  matching,
  normalizeCandidates,
  resolveCandidateById,
  resourceKey,
  sameContent,
} from '../resource.js'

export type TrackedSource = Omit<GithubSource, 'keys'> & {
  bindings: Record<string, string>
  excluded: string[]
  watchAll: boolean
}

export type RepositoryState = {
  resources: Resource[]
  sources: TrackedSource[]
}

export function githubOptionsOf(
  source: Pick<GithubSource, 'sourceMode' | 'ref' | 'asset' | 'subPath'>,
): GithubSourceOptions {
  return {
    ...(source.sourceMode && { mode: source.sourceMode }),
    ...(source.ref && { ref: source.ref }),
    ...(source.asset && { asset: source.asset }),
    ...(source.subPath && { subPath: source.subPath }),
  }
}

export function summarizeGithubUpdateChanges(
  before: Map<string, Resource>,
  after: Resource[],
  keysBefore: Set<string>,
  bindingsAfter: Record<string, string>,
): GithubUpdatePreview['changes'] {
  const boundAfter = new Set(Object.values(bindingsAfter))
  const changes: GithubUpdatePreview['changes'] = []
  for (const resource of after) {
    const key = resourceKey(resource)
    const previous = before.get(key)
    if (!previous) changes.push({ key, action: 'add' })
    else if (!sameContent(previous, resource))
      changes.push({ key, action: 'overwrite' })
    else if (!keysBefore.has(key) && boundAfter.has(key))
      changes.push({ key, action: 'link' })
    else if (keysBefore.has(key) && !boundAfter.has(key))
      changes.push({ key, action: 'unlink' })
  }
  for (const key of before.keys())
    if (!after.some((r) => resourceKey(r) === key))
      changes.push({ key, action: 'delete' })
  return changes
}

export function sourceSummary({
  id,
  url,
  revision,
  bindings,
  sourceMode,
  ref,
  asset,
  subPath,
}: TrackedSource): GithubSource {
  return {
    id,
    url,
    revision,
    keys: [...new Set(Object.values(bindings))].sort(),
    ...(sourceMode && { sourceMode }),
    ...(ref && { ref }),
    ...(asset && { asset }),
    ...(subPath && { subPath }),
  }
}

function githubCandidateId(
  sourceId: string,
  resource: Resource,
  includeFormat: boolean,
) {
  const parts = [sourceId, resource.sourcePath ?? '', resourceKey(resource)]
  if (includeFormat && resource.kind === 'plugin')
    parts.push(resource.format ?? '')
  return createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 24)
}

export function githubCandidates(
  github: Pick<GithubSource, 'id' | 'url'>,
  resources: Resource[],
) {
  return normalizeCandidates(
    resources.map((resource) => ({
      id: githubCandidateId(github.id, resource, true),
      targetId: github.url,
      resource,
    })),
  )
}

export function preferredGithubCandidates(candidates: Candidate[]) {
  const preferred: Candidate[] = []
  for (const candidate of candidates) {
    if (
      !preferred.some((item) => matching([item.resource], candidate.resource))
    )
      preferred.push(candidate)
  }
  return preferred
}

export function githubUpdateCandidates(
  source: TrackedSource,
  found: Resource[],
  resources: Map<string, Resource>,
) {
  const candidates = githubCandidates(source, found)
  const slots = found.map((resource) =>
    githubCandidateId(source.id, resource, false),
  )
  const excluded = new Set(source.excluded)
  for (const [index, candidate] of candidates.entries()) {
    if (excluded.has(candidate.id)) excluded.add(slots[index])
  }
  const directBindings = new Map<string, string>()
  const legacyMatches = new Map<string, Candidate[]>()
  const candidateIds = new Set(candidates.map((candidate) => candidate.id))
  const available = candidates.filter((candidate, index) => {
    const legacyId = slots[index]
    if (excluded.has(legacyId)) return false
    const portableId =
      candidate.resource.kind === 'plugin' &&
      candidate.resource.format !== 'portable'
        ? githubCandidateId(
            source.id,
            { ...candidate.resource, format: 'portable' },
            true,
          )
        : undefined
    if (Object.hasOwn(source.bindings, candidate.id)) {
      directBindings.set(candidate.id, source.bindings[candidate.id])
    } else if (Object.hasOwn(source.bindings, legacyId)) {
      const matches = legacyMatches.get(legacyId) ?? []
      matches.push(candidate)
      legacyMatches.set(legacyId, matches)
    } else if (
      portableId &&
      !candidateIds.has(portableId) &&
      Object.hasOwn(source.bindings, portableId)
    ) {
      const matches = legacyMatches.get(portableId) ?? []
      matches.push(candidate)
      legacyMatches.set(portableId, matches)
    }
    return true
  })
  for (const [legacyId, matches] of legacyMatches) {
    const key = source.bindings[legacyId]
    const format = resources.get(key)?.format
    const best =
      matches.find((item) => item.resource.format === format) ?? matches[0]
    directBindings.set(best.id, key)
  }

  const bound = available.filter(({ id }) => directBindings.has(id))
  if (!source.watchAll) return { eligible: bound, bindings: directBindings }
  const unbound = available.filter(({ id }) => !directBindings.has(id))
  return {
    eligible: preferredGithubCandidates([...bound, ...unbound]),
    bindings: directBindings,
  }
}

export function importGithubResources(
  resources: Resource[],
  candidates: Candidate[],
  choices: Selection[],
  sources: TrackedSource[],
) {
  const tracked = new Set(
    sources.flatMap((source) => Object.values(source.bindings)),
  )
  const selected = new Set(
    choices.map((choice) => resolveCandidateById(candidates, choice?.id).id),
  )
  for (const candidate of candidates) {
    if (!selected.has(candidate.id)) continue
    const existing = matching(resources, candidate.resource)
    if (
      existing &&
      !existing.tags?.length &&
      !tracked.has(resourceKey(existing)) &&
      sameContent(existing, candidate.resource)
    ) {
      existing.tags = ['本地']
    }
  }
  return importSelected(resources, candidates, choices)
}
