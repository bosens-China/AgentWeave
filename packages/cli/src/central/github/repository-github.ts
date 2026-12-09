import type {
  Candidate,
  GithubSource,
  Resource,
  Selection,
} from '@agentweave/protocol'
import { createHash } from 'node:crypto'
import {
  importSelected,
  matching,
  normalizeCandidates,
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

export function sourceSummary({
  id,
  url,
  revision,
  bindings,
}: TrackedSource): GithubSource {
  return {
    id,
    url,
    revision,
    keys: [...new Set(Object.values(bindings))].sort(),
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
  const available = candidates.filter((candidate, index) => {
    const legacyId = slots[index]
    if (excluded.has(legacyId)) return false
    if (Object.hasOwn(source.bindings, candidate.id)) {
      directBindings.set(candidate.id, source.bindings[candidate.id])
    } else if (Object.hasOwn(source.bindings, legacyId)) {
      const matches = legacyMatches.get(legacyId) ?? []
      matches.push(candidate)
      legacyMatches.set(legacyId, matches)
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
  const selected = new Set(choices.map((choice) => choice.id))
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
