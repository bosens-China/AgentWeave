import type {
  Resource,
  SyncRequest,
  SyncNotice,
  SyncChange,
  Target,
} from '@agentweave/protocol'

export type McpLocation = {
  path: string
  key: string
  format: 'jsonc' | 'toml'
  variant: string
}
export type NativePluginKind =
  | 'codex'
  | 'claude'
  | 'cursor'
  | 'antigravity'
  | 'pi'
  | 'copilot'
export type PluginLocation = { kind: NativePluginKind; root: string }
export type TargetConfig = Pick<Target, 'id' | 'name'> & {
  root: string
  skills?: string
  sharedSkills?: string[]
  flatSkills?: boolean
  instructions?: string
  instructionsLimit?: number
  mcp?: McpLocation
  legacyMcp?: McpLocation
  plugin?: PluginLocation
}
export type NativeTarget = TargetConfig &
  Target & { home: string; skills: string; sharedSkills: string[] }

export type Tree = {
  files: Record<string, string>
  modes?: Record<string, number>
}
export type FileOperation = Partial<Tree> & {
  path: string
  expected: string | null
  text?: string
  mode?: number
  verifyTree?: boolean
  beforeFingerprint?: string
}
export type ResourceEntry = {
  path: string
  expected: string | null
  resource: Resource
  updatedAt?: string
  physicalHash?: string
}
export type PluginEntry = ResourceEntry & {
  nativeId?: string
  enabled?: boolean
  managedBy?: 'builtin' | 'unverified-bundle' | 'account'
}
export type PluginOperation = {
  id: string
  payload?: Tree
  current?: PluginEntry
  beforeFingerprint: string
}
export type SectionPlan = {
  provided?: { plugin: string; resource: Resource }[]
  notices?: SyncNotice[]
  aligned?: { id: string; path: string; local: string }[]
  changes: (SyncChange & {
    beforeHash?: string
    afterHash?: string
    afterPath?: string
  })[]
  operations: FileOperation[]
  pluginOperations?: PluginOperation[]
  skipped?: Record<string, string>
}
export type SyncBaselines = Record<string, { local: string; central: string }>
export type SyncOptions = SyncRequest & {
  home?: string
  baselines?: SyncBaselines
  resources: Resource[]
  builtinMcps?: Resource[]
}
