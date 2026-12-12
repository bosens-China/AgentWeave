import type { ComparedCandidate } from '@agentweave/protocol'

export function fileCountOf(candidate: ComparedCandidate): number {
  return (
    candidate.resource.fileCount ??
    candidate.resource.filePaths?.length ??
    (candidate.resource.files
      ? Object.keys(candidate.resource.files).length
      : 0)
  )
}
