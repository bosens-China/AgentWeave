import type {
  BuildInstallMethod,
  BuildInstallStep,
  BuildManifest,
  BuildTargetSummary,
} from '@agentweave/protocol'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  findExecutable,
  resolveBuiltinTargetRoot,
  resolveSafeHomePath,
  resolveSafeSubpath,
} from './detect.js'

const exec = promisify(execFile)

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

type FileSnapshot = {
  files: Record<string, Buffer>
  modes: Record<string, number>
}

async function readLocalTreeSafe(root: string): Promise<FileSnapshot> {
  const absRoot = resolve(root)
  const files: Record<string, Buffer> = {}
  const modes: Record<string, number> = {}

  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = join(current, entry.name)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        throw new Error(
          `构建产物包含符号链接，出于安全原因拒绝安装：${fullPath}`,
        )
      }
      if (info.isDirectory()) {
        await walk(fullPath)
      } else if (info.isFile()) {
        const rel = relative(absRoot, fullPath).split(sep).join('/')
        files[rel] = await readFile(fullPath)
        if ((info.mode & 0o111) !== 0) {
          modes[rel] = info.mode & 0o777
        }
      }
    }
  }

  await walk(absRoot)
  return { files, modes }
}

async function writeTreeFiles(
  destDir: string,
  snapshot: FileSnapshot,
): Promise<number> {
  await rm(destDir, { recursive: true, force: true })
  await mkdir(destDir, { recursive: true })
  const entries = Object.entries(snapshot.files)
  for (const [rel, content] of entries) {
    const fullPath = join(destDir, rel)
    await mkdir(dirname(fullPath), { recursive: true })
    await writeFile(fullPath, content)
    const mode = snapshot.modes[rel]
    if (mode !== undefined) {
      await chmod(fullPath, mode)
    }
  }
  return entries.length
}

function hashSnapshot(snapshot: FileSnapshot): string {
  const hash = createHash('sha256')
  for (const rel of Object.keys(snapshot.files).sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(snapshot.files[rel])
    hash.update(String(snapshot.modes[rel] ?? 0))
  }
  return hash.digest('hex')
}

/**
 * Strip `//` line comments, `/* ... *\/` block comments, and trailing commas
 * outside JSON strings so JSONC config files (like `opencode.json`) parse
 * cleanly with zero runtime dependencies.
 */
function stripJsonc(input: string): string {
  let out = ''
  let i = 0
  let inString = false
  let escaped = false
  while (i < input.length) {
    const ch = input[i]
    const next = input[i + 1]
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      i += 2
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  // Remove trailing commas before `}` or `]` outside strings.
  let cleaned = ''
  inString = false
  escaped = false
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j]
    if (inString) {
      cleaned += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      continue
    }
    if (ch === ',') {
      let k = j + 1
      while (k < out.length && /\s/u.test(out[k])) k += 1
      if (out[k] === '}' || out[k] === ']') continue
    }
    cleaned += ch
  }
  return cleaned
}

async function readJsonObjectOrEmpty(
  filePath: string,
): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return {}
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonc(raw.replace(/^\uFEFF/u, '')))
  } catch (error) {
    throw new Error(`目标 JSON 配置文件无法解析：${filePath}`, { cause: error })
  }
  if (!isRecord(parsed)) {
    throw new Error(`目标 JSON 配置文件根节点必须是对象：${filePath}`)
  }
  return parsed
}

function arrayEntrySource(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (isRecord(entry) && typeof entry.source === 'string') return entry.source
  return undefined
}

async function executeNativeCliStep(options: {
  cli: 'codex' | 'claude'
  home: string
  pluginName: string
  builtDir: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[]; filesWritten: number }> {
  const { cli, home, pluginName, builtDir, dryRun } = options
  const targetName = cli === 'codex' ? 'Codex' : 'Claude Code'
  const targetRoot = await resolveBuiltinTargetRoot(cli, home)
  const snapshot = await readLocalTreeSafe(builtDir)
  const binary = await findExecutable([cli], home)
  const market = `agentweave-${pluginName.toLowerCase().slice(0, 36)}-${hashSnapshot(snapshot).slice(0, 16)}`
  const marketRoot = await resolveSafeHomePath(
    home,
    join(targetRoot, 'plugins/agentweave-marketplaces', market),
    pluginName,
    'native-cli.marketplace',
  )

  if (dryRun) {
    return {
      paths: [marketRoot],
      warnings: binary
        ? []
        : [
            `未在 PATH 中找到 ${cli} 命令，实际安装前请先安装 ${targetName} CLI`,
          ],
      filesWritten: Object.keys(snapshot.files).length,
    }
  }

  if (!binary) {
    throw new Error(
      `未找到 ${targetName} 命令行程序（${cli}），无法执行原生插件安装`,
    )
  }

  const pluginRel = `plugins/${pluginName}`
  const bundleFiles: Record<string, Buffer> = {}
  const bundleModes: Record<string, number> = {}
  for (const [rel, data] of Object.entries(snapshot.files)) {
    bundleFiles[`${pluginRel}/${rel}`] = data
  }
  for (const [rel, mode] of Object.entries(snapshot.modes)) {
    bundleModes[`${pluginRel}/${rel}`] = mode
  }
  if (cli === 'codex') {
    bundleFiles['.agents/plugins/marketplace.json'] = Buffer.from(
      `${JSON.stringify(
        {
          name: market,
          interface: { displayName: `AgentWeave · ${pluginName}` },
          plugins: [
            {
              name: pluginName,
              source: { source: 'local', path: `./${pluginRel}` },
              policy: {
                installation: 'AVAILABLE',
                authentication: 'ON_INSTALL',
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  } else {
    bundleFiles['.claude-plugin/marketplace.json'] = Buffer.from(
      `${JSON.stringify(
        {
          name: market,
          owner: { name: 'AgentWeave' },
          plugins: [{ name: pluginName, source: `./${pluginRel}` }],
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }

  await writeTreeFiles(marketRoot, { files: bundleFiles, modes: bundleModes })

  const envKey = cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    [envKey]: targetRoot,
    CI: '1',
  }
  const nativeId = `${pluginName}@${market}`
  const run = (args: string[]) =>
    exec(binary, ['plugin', ...args], {
      cwd: home,
      env,
      timeout: 45_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })

  await run([
    'marketplace',
    'add',
    marketRoot,
    ...(cli === 'codex' ? ['--json'] : []),
  ])
  await run(
    cli === 'codex'
      ? ['add', nativeId, '--json']
      : ['install', nativeId, '--scope', 'user'],
  )

  return {
    paths: [marketRoot],
    warnings: [],
    filesWritten: Object.keys(snapshot.files).length,
  }
}

async function executeStep(options: {
  step: BuildInstallStep
  home: string
  pluginName: string
  builtDir: string
  dryRun: boolean
}): Promise<{ paths: string[]; warnings: string[]; filesWritten: number }> {
  const { step, home, pluginName, builtDir, dryRun } = options

  if (step.type === 'native-cli') {
    return executeNativeCliStep({
      cli: step.cli,
      home,
      pluginName,
      builtDir,
      dryRun,
    })
  }

  if (step.type === 'copy-dir') {
    const srcDir = resolveSafeSubpath(
      builtDir,
      step.from ?? '.',
      'copy-dir.from',
    )
    const destDir = await resolveSafeHomePath(
      home,
      step.to,
      pluginName,
      'copy-dir.to',
    )
    const snapshot = await readLocalTreeSafe(srcDir)
    const filesWritten = dryRun
      ? Object.keys(snapshot.files).length
      : await writeTreeFiles(destDir, snapshot)
    return { paths: [destDir], warnings: [], filesWritten }
  }

  if (step.type === 'copy-skills') {
    const srcRoot = resolveSafeSubpath(
      builtDir,
      step.from ?? 'skills',
      'copy-skills.from',
    )
    const destBase = await resolveSafeHomePath(
      home,
      step.to,
      pluginName,
      'copy-skills.to',
    )
    const entries = await readdir(srcRoot, { withFileTypes: true })
    const paths: string[] = []
    let filesWritten = 0
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      const skillSrc = join(srcRoot, entry.name)
      const snapshot = await readLocalTreeSafe(skillSrc)
      if (!Object.hasOwn(snapshot.files, 'SKILL.md')) continue
      const skillDest = await resolveSafeHomePath(
        home,
        resolveSafeSubpath(destBase, entry.name, 'copy-skills.name'),
        pluginName,
        'copy-skills.destination',
      )
      paths.push(skillDest)
      filesWritten += dryRun
        ? Object.keys(snapshot.files).length
        : await writeTreeFiles(skillDest, snapshot)
    }
    return { paths, warnings: [], filesWritten }
  }

  if (step.type === 'merge-json') {
    const targetFile = await resolveSafeHomePath(
      home,
      step.path,
      pluginName,
      'merge-json.path',
    )
    if (!dryRun) {
      const doc = await readJsonObjectOrEmpty(targetFile)
      const existing = isRecord(doc[step.key])
        ? (doc[step.key] as Record<string, unknown>)
        : {}
      doc[step.key] = { ...existing, ...step.entries }
      await mkdir(dirname(targetFile), { recursive: true })
      await writeFile(targetFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    }
    return { paths: [targetFile], warnings: [], filesWritten: 1 }
  }

  if (step.type === 'register-json-array') {
    const targetFile = await resolveSafeHomePath(
      home,
      step.path,
      pluginName,
      'register-json-array.path',
    )
    const entryValue = await resolveSafeHomePath(
      home,
      step.value,
      pluginName,
      'register-json-array.value',
    )
    if (!dryRun) {
      const doc = await readJsonObjectOrEmpty(targetFile)
      const list = Array.isArray(doc[step.key])
        ? [...(doc[step.key] as unknown[])]
        : []
      if (!list.some((item) => arrayEntrySource(item) === entryValue)) {
        list.push(entryValue)
      }
      doc[step.key] = list
      await mkdir(dirname(targetFile), { recursive: true })
      await writeFile(targetFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    }
    return { paths: [targetFile], warnings: [], filesWritten: 1 }
  }

  throw new Error(
    `不支持的安装步骤类型：${String((step as { type?: unknown }).type)}`,
  )
}

export type InstalledTargetOutcome = {
  targetId: string
  targetName: string
  pluginName: string
  method: BuildInstallMethod
  paths: string[]
  warnings: string[]
  filesWritten: number
}

export type InstallFromManifestOptions = {
  buildDir: string
  manifest: BuildManifest
  targets: string[]
  plugins?: string[]
  home?: string
  dryRun?: boolean
}

export type InstallFromManifestResult = {
  plugins: string[]
  dryRun: boolean
  results: InstalledTargetOutcome[]
}

export async function installFromBuildManifest(
  options: InstallFromManifestOptions,
): Promise<InstallFromManifestResult> {
  const absBuildDir = resolve(options.buildDir)
  const home = resolve(options.home ?? homedir())
  const dryRun = options.dryRun === true
  const targetIds = [
    ...new Set(options.targets.map((t) => t.trim()).filter(Boolean)),
  ]
  if (!targetIds.length) {
    throw new Error('请至少选择一个要安装的目标平台')
  }

  const pluginFilter = options.plugins?.length
    ? new Set(options.plugins.map((p) => p.trim()).filter(Boolean))
    : null

  const availableTargets = new Set(
    options.manifest.targets.map((t) => t.targetId),
  )
  for (const id of targetIds) {
    if (!availableTargets.has(id)) {
      throw new Error(
        `构建产物中不包含目标平台「${id}」（可选：${[...availableTargets].join('、')}）`,
      )
    }
  }

  const matchedSummaries: BuildTargetSummary[] =
    options.manifest.targets.filter((entry) => {
      if (!targetIds.includes(entry.targetId)) return false
      if (!pluginFilter) return true
      const name = entry.pluginName ?? options.manifest.pluginName
      return pluginFilter.has(name)
    })

  if (!matchedSummaries.length) {
    throw new Error('按指定的平台与插件筛选后没有可安装的构建产物')
  }

  const results: InstalledTargetOutcome[] = []
  const installedPlugins = new Set<string>()

  for (const entry of matchedSummaries) {
    const pluginName = entry.pluginName ?? options.manifest.pluginName
    const plan = entry.install
    if (!plan) {
      throw new Error(
        `构建清单缺少目标「${entry.targetId}」的声明式安装元数据（install），请使用新版 @agentweave/core 重新构建`,
      )
    }
    if (!plan.supported) {
      throw new Error(
        `目标「${plan.targetName} (${entry.targetId})」不支持独立安装器消费：${plan.unsupportedReason ?? '未提供声明式安装步骤'}`,
      )
    }

    const builtDir = resolveSafeSubpath(
      absBuildDir,
      entry.dir,
      `target(${entry.targetId}).dir`,
    )
    const paths: string[] = []
    const warnings = [...entry.warnings]
    let filesWritten = 0

    for (const step of plan.steps) {
      const stepOutcome = await executeStep({
        step,
        home,
        pluginName,
        builtDir,
        dryRun,
      })
      paths.push(...stepOutcome.paths)
      warnings.push(...stepOutcome.warnings)
      filesWritten += stepOutcome.filesWritten
    }

    installedPlugins.add(pluginName)
    results.push({
      targetId: entry.targetId,
      targetName: plan.targetName,
      pluginName,
      method: plan.method,
      paths,
      warnings,
      filesWritten,
    })
  }

  return {
    plugins: [...installedPlugins],
    dryRun,
    results,
  }
}
