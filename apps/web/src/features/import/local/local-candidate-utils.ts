import type { ComparedCandidate } from '@agentweave/protocol'

export function fileCountOf(candidate: ComparedCandidate): number {
  return candidate.resource.files
    ? Object.keys(candidate.resource.files).length
    : 0
}
