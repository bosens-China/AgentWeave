export type OperationProgressPhase =
  | 'acquire'
  | 'detect'
  | 'plan'
  | 'target'
  | 'step'
  | 'cleanup'
  | 'done'

export type OperationProgressStatus =
  | 'start'
  | 'update'
  | 'success'
  | 'error'
  | 'skip'

export type OperationProgressEvent = {
  phase: OperationProgressPhase
  status: OperationProgressStatus
  message: string
  targetId?: string
  targetName?: string
  current?: number
  total?: number
  durationMs?: number
  bytesLoaded?: number
  bytesTotal?: number
}

export type OperationProgressReporter = (event: OperationProgressEvent) => void

export type SkillShadowConflict = {
  skillId: string
  skillName: string
  pluginName: string
  targetId: string
  targetName: string
  shadowedByPath: string
  sameContent: boolean
  isSymlink: boolean
  symlinkTarget?: string
}
