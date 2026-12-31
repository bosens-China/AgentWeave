import type { ResourceKind } from '@agentweave/protocol'

export type ConflictChoice = 'local' | 'remote'

export type RemoteConfig = {
  enabled: boolean
  url: string
  branch: string
  autoPush: boolean
  autoDistribute: boolean
  syncDeletes: boolean
  pollIntervalSec: number
  notify: boolean
  allowSecrets?: boolean
  deviceId: string
}

export type RemoteConflictItem = {
  key: string
  kind: ResourceKind | 'policy'
  id: string
  name: string
  localSummary: string
  remoteSummary: string
}

export type SecretFinding = {
  path: string
  location: string
  reason: string
  preview: string
}

export type RemoteRuntimeState = {
  lastSyncedCommit?: string
  lastCheckedAt?: string
  lastSyncedAt?: string
  lastPushAt?: string
  state: 'idle' | 'syncing' | 'conflict' | 'error'
  lastError?: string
  lastWarnings?: string[]
  conflicts?: RemoteConflictItem[]
  lastNotifiedKey?: string
  lastWarningNotifyKey?: string
  daemonPid?: number
  daemonStartedAt?: string
}

export type RemoteCompareItem = {
  key: string
  kind: ResourceKind | 'policy'
  id: string
  name: string
}

export type RemoteJoinPlan = {
  mode: 'bootstrap-push' | 'fresh-pull' | 'join-merge' | 'already-linked'
  url: string
  branch: string
  remoteEmpty: boolean
  localEmpty: boolean
  localExistingCount?: number
  localExistingKeys?: string[]
  remoteOnly: RemoteCompareItem[]
  localOnly: RemoteCompareItem[]
  same: RemoteCompareItem[]
  conflicts: RemoteConflictItem[]
  secretWarnings: SecretFinding[]
  requiresResolution: boolean
}

export type RemoteInitResult = RemoteJoinPlan & {
  applied: boolean
  commit?: string
  pushed?: boolean
  distributed?: {
    appliedTargets: string[]
    changes: number
    skipped: boolean
    warnings?: string[]
  }
  autostart?: AutostartStatus
}

export type RemotePushResult = {
  status: 'pushed' | 'up-to-date' | 'conflict' | 'blocked-secrets' | 'skipped'
  commit?: string
  message?: string
  conflicts?: RemoteConflictItem[]
  secretWarnings?: SecretFinding[]
  crossOsWarnings?: string[]
}

export type RemotePullResult = {
  status: 'pulled' | 'up-to-date' | 'conflict' | 'error'
  previousCommit?: string
  commit?: string
  changed: boolean
  removedResources: string[]
  prunedCount?: number
  distributed?: {
    appliedTargets: string[]
    changes: number
    skipped: boolean
    warnings?: string[]
  }
  conflicts?: RemoteConflictItem[]
  secretWarnings?: SecretFinding[]
  warnings?: string[]
  message?: string
}

export type RemoteSyncResult = {
  status: 'synced' | 'up-to-date' | 'conflict' | 'blocked-secrets' | 'error'
  pulled: RemotePullResult
  pushed?: RemotePushResult
  message?: string
}

export type RemoteResolveResult = {
  applied: boolean
  conflicts: RemoteConflictItem[]
  resolved?: Record<string, ConflictChoice>
  commit?: string
  pushed?: boolean
  distributed?: {
    appliedTargets: string[]
    changes: number
    skipped: boolean
    warnings?: string[]
  }
  warnings?: string[]
  message?: string
}

export type RemoteConfigPatch = Partial<
  Pick<
    RemoteConfig,
    | 'pollIntervalSec'
    | 'autoPush'
    | 'autoDistribute'
    | 'syncDeletes'
    | 'notify'
    | 'allowSecrets'
  >
>

export type RemoteConfigUpdateResult = {
  config: RemoteConfig
  changed: boolean
  autostart?: AutostartStatus
  message: string
}

export type AutostartStatus = {
  platform: NodeJS.Platform
  supported: boolean
  installed: boolean
  active?: boolean
  method: 'windows-task' | 'macos-launchd' | 'linux-systemd' | 'unsupported'
  configPath?: string
  launcherPath?: string
  taskName?: string
  command?: string
  envPath?: string
  warnings?: string[]
  dryRun?: boolean
  message?: string
}

export type RemoteStatusResult = {
  configured: boolean
  config?: RemoteConfig
  runtime: RemoteRuntimeState
  git: {
    initialized: boolean
    branch?: string
    head?: string
    remoteUrl?: string
    dirty: boolean
    ahead?: number
    behind?: number
  }
  daemon: {
    running: boolean
    pid?: number
    startedAt?: string
  }
  autostart: AutostartStatus
}
