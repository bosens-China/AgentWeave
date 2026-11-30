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
} from './resource.js'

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

export function githubCandidates(
  github: Pick<GithubSource, 'id' | 'url'>,
  resources: Resource[],
) {
  return normalizeCandidates(
    resources.map((resource) => ({
      id: createHash('sha256')
        .update(
          JSON.stringify([
            github.id,
            resource.sourcePath ?? '',
            resourceKey(resource),
          ]),
        )
        .digest('hex')
        .slice(0, 24),
      targetId: github.url,
      resource,
    })),
  )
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
