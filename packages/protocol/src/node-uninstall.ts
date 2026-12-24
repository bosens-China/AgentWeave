import {
  access,
  constants,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import {
  extractManagedBlock,
  pluginInstructionBlockId,
  removeManagedBlock,
} from './instruction-block.js'
import type { AdapterUninstallResult } from './adapter.js'

export {
  buildWindowsBatchExecSpec,
  escapeWindowsCmdArg,
  execFileCrossPlatform,
  formatExecErrorDetail,
  isWindowsBatchFile,
  type CrossPlatformExecOptions,
  type CrossPlatformExecResult,
  type WindowsBatchExecSpec,
} from './node-exec.js'
export { underSyncLock } from './node-plugin-lock.js'
export {
  applyPluginCleanup,
  cleanupVerifiedResidualsQuietly,
  inspectPluginCleanup,
  recordPendingCleanup,
} from './node-cleanup.js'
export {
  createStageDir,
  defaultStageRoot,
  describeBusyFsError,
  isBusyFsError,
  isCrossDeviceError,
  renameWithBusyRetry,
  syncDirectoryInPlace,
  type InPlaceSyncOptions,
  type InPlaceSyncResult,
  type SyncFileEntry,
} from './node-tree-sync.js'
export { uninstallNativeCliPlugin } from './node-native-uninstall.js'
export {
  codexAgentManagedHeader,
  isCodexAgentManagedByPlugin,
  parseCodexAgentOwner,
  removeManagedCodexAgents,
} from './node-codex-agents.js'
export {
  MAX_TAR_GZ_BYTES,
  MAX_TAR_GZ_EXPANDED_BYTES,
  MAX_TAR_GZ_FILES,
  TAR_BLOCK_SIZE,
  parseTarGzBuffer,
  type ParseTarGzOptions,
  type TarGzEntry,
} from './node-tar-gz.js'

export function assertSafePluginName(pluginName: string): string {
  const normalized = pluginName.trim()
  if (!normalized || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(normalized)) {
    throw new Error(`插件名称不合法或包含非法路径字符：${pluginName}`)
  }
  return normalized
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

export function resolveEnvRoot(
  home: string,
  envVar: string,
  fallbackRel: string,
): string {
  const resolvedHome = resolve(home)
  const configured =
    resolvedHome === resolve(homedir()) ? process.env[envVar] : undefined
  return configured && isAbsolute(configured)
    ? resolve(configured)
    : resolve(resolvedHome, fallbackRel)
}

export async function resolveAntigravityRoot(home: string): Promise<string> {
  const gemini = join(resolve(home), '.gemini')
  if (
    (await pathExists(join(gemini, 'antigravity/skills'))) &&
    !(await pathExists(join(gemini, 'config/.migrated'))) &&
    !(await pathExists(join(gemini, 'config/skills')))
  ) {
    return join(gemini, 'antigravity')
  }
  return join(gemini, 'config')
}

export async function findExecutableInPath(
  commands: string[],
  home: string,
): Promise<string | null> {
  const resolvedHome = resolve(home)
  const currentUser = resolvedHome === resolve(homedir())
  const searchDirs = new Set<string>(
    currentUser
      ? (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
      : [],
  )
  for (const rel of ['.local/bin', 'bin', '.bun/bin', '.cargo/bin']) {
    searchDirs.add(join(resolvedHome, rel))
  }
  if (process.platform === 'win32') {
    searchDirs.add(join(resolvedHome, 'AppData/Roaming/npm'))
    searchDirs.add(join(resolvedHome, 'AppData/Local/pnpm'))
  }
  if (process.platform === 'darwin' && commands.includes('codex')) {
    searchDirs.add(
      join(resolvedHome, 'Applications/Codex.app/Contents/Resources'),
    )
    if (currentUser) {
      searchDirs.add('/Applications/Codex.app/Contents/Resources')
      searchDirs.add(
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
      )
    }
  }
  const extensions =
    process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : ['']

  for (const dir of searchDirs) {
    for (const command of commands) {
      for (const ext of extensions) {
        const candidate = join(dir, `${command}${ext}`)
        try {
          await access(
            candidate,
            process.platform === 'win32' ? constants.F_OK : constants.X_OK,
          )
          const info = await stat(candidate)
          if (info.isFile()) return candidate
        } catch {
          // Try next candidate.
        }
      }
    }
  }
  return null
}

export async function removeInstructionBlockFromFiles(
  filePaths: string[],
  pluginName: string,
  dryRun: boolean,
): Promise<{
  found: boolean
  paths: string[]
  warnings: string[]
  removedItems: string[]
}> {
  const blockId = pluginInstructionBlockId(pluginName)
  const paths: string[] = []
  const warnings: string[] = []
  const removedItems: string[] = []
  let found = false

  for (const filePath of filePaths) {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch {
      continue
    }
    let matched: boolean
    try {
      matched = extractManagedBlock(raw, blockId).found
    } catch (error) {
      warnings.push(
        `${filePath}：${error instanceof Error ? error.message : String(error)}`,
      )
      continue
    }
    if (!matched) continue
    found = true
    paths.push(filePath)
    removedItems.push(`规则区块 <!-- ${blockId}:start/end -->`)
    if (!dryRun) {
      const removed = removeManagedBlock(raw, blockId)
      if (removed.found) {
        if (removed.empty) {
          await rm(filePath, { force: true })
        } else {
          await writeFile(filePath, removed.text, 'utf8')
        }
      }
    }
  }

  return { found, paths, warnings, removedItems }
}

export async function removePluginDirectoryAt(
  pluginDir: string,
  pluginName: string,
  dryRun: boolean,
): Promise<AdapterUninstallResult> {
  if (!(await pathExists(pluginDir))) {
    return { found: false, paths: [], warnings: [], removedItems: [] }
  }
  if (!dryRun) {
    await rm(pluginDir, { recursive: true, force: true })
  }
  return {
    found: true,
    paths: [pluginDir],
    warnings: [],
    removedItems: [`插件目录 ${pluginName}`],
  }
}
