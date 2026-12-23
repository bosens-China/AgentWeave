import {
  ADAPTER_API_VERSION,
  definePlatformAdapter,
  type BuildInstallStep,
} from '@agentweave/protocol'
import {
  assertSafePluginName,
  pathExists,
  removeInstructionBlockFromFiles,
  resolveEnvRoot,
} from '@agentweave/protocol/node'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { planPlugins, readPlugins } from './runtime.js'
import {
  MANIFEST_FILE,
  OWNERSHIP_FILE,
  PACKAGE_FOLDER,
  completePiPackage,
  discoverRemotePiPackages,
  sourceOf,
} from './shared.js'

function parseJsoncObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^\uFEFF/u, '')
    .replace(
      /("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu,
      (m, str: string) => str ?? '',
    )
    .replace(
      /("(?:\\.|[^"\\])*")|,\s*([}\]])/gu,
      (_m, str: string, close: string) => str ?? close,
    )
  const parsed = JSON.parse(cleaned) as unknown
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null
}

async function readRecordedPiMcpServers(
  pkgDir: string,
): Promise<string[] | undefined> {
  try {
    const raw = await readFile(join(pkgDir, OWNERSHIP_FILE), 'utf8')
    const parsed = parseJsoncObject(raw)
    if (!parsed || !Array.isArray(parsed.mcpServers)) return undefined
    return parsed.mcpServers.filter(
      (item): item is string => typeof item === 'string' && item.trim() !== '',
    )
  } catch {
    return undefined
  }
}

export const piAdapter = definePlatformAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'pi',
  name: 'Pi',
  platformVersion: '>=0.1.0',
  defaultBuildTarget: false,
  detect: {
    commands: ['pi'],
    paths: ['~/.pi/agent'],
  },
  paths: {
    root: '~/.pi/agent',
    skills: '~/.agents/skills',
    usesSharedSkills: true,
    privateSkills: '~/.pi/agent/skills',
    flatSkills: true,
    instructions: ['~/.pi/agent/AGENTS.override.md', '~/.pi/agent/AGENTS.md'],
    mcp: {
      path: '~/.pi/agent/mcp.json',
      key: 'mcpServers',
      format: 'jsonc',
      variant: 'pi',
    },
  },
  resolvePaths(home) {
    const resolvedHome = resolve(home)
    const root = resolveEnvRoot(
      resolvedHome,
      'PI_CODING_AGENT_DIR',
      '.pi/agent',
    )
    return {
      root,
      skills: join(resolvedHome, '.agents/skills'),
      usesSharedSkills: true,
      privateSkills: join(root, 'skills'),
      flatSkills: true,
      instructions: [join(root, 'AGENTS.override.md'), join(root, 'AGENTS.md')],
      mcp: {
        path: join(root, 'mcp.json'),
        key: 'mcpServers',
        format: 'jsonc',
        variant: 'pi',
      },
    }
  },
  build: {
    privateDir: '.pi',
    compile(source) {
      const files: Record<string, string> = {}
      const modes: Record<string, number> = {}
      const warnings: string[] = [...new Set(source.warnings ?? [])]
      const pushWarning = (message: string) => {
        if (!warnings.includes(message)) warnings.push(message)
      }
      for (const skill of source.skills ?? []) {
        const prefix = `skills/${skill.id}/`
        for (const [rel, data] of Object.entries(skill.files ?? {})) {
          files[`${prefix}${rel}`] = data
        }
        for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
          modes[`${prefix}${rel}`] = mode
        }
      }
      if (source.assets) {
        for (const [rel, data] of Object.entries(source.assets.files ?? {})) {
          if (!Object.hasOwn(files, rel)) files[rel] = data
        }
        for (const [rel, mode] of Object.entries(source.assets.modes ?? {})) {
          if (!Object.hasOwn(modes, rel)) modes[rel] = mode
        }
      }
      if ((source.agents ?? []).length) {
        pushWarning(
          `${source.meta.name} → Pi：该平台不支持插件子智能体，已跳过 ${source.agents.length} 项`,
        )
      }
      if (source.hooks && Object.keys(source.hooks.hooks ?? {}).length) {
        pushWarning(
          `${source.meta.name} → Pi：该平台不支持声明式 hooks.json（如需运行期拦截请提供 .pi/extensions/ 扩展）`,
        )
      }
      if ((source.rules ?? []).length) {
        const fallback = source.config?.rules?.fallbackToInstructions !== false
        if (!fallback) {
          const ruleNames = source.rules.map((r) => r.filename).join('、')
          pushWarning(
            `${source.meta.name} → Pi：该平台不支持插件级规则，构建产物不会包含 rules（${ruleNames}）`,
          )
        }
      }
      completePiPackage(files, modes, source.meta, source.platforms?.pi)
      return {
        tree: Object.keys(modes).length ? { files, modes } : { files },
        warnings,
      }
    },
  },
  installer: {
    support: 'partial',
    buildInstallPlan({ source, buildMcpStep, buildRulesFallbackStep }) {
      const steps: BuildInstallStep[] = []
      const mcpStep = buildMcpStep()
      const hasSkills = Boolean(source.skills?.length)
      const piOverlayFiles = Object.keys(source.platforms?.pi?.files ?? {})
      const hasPiPackagePayload =
        hasSkills ||
        piOverlayFiles.some(
          (p) =>
            p === MANIFEST_FILE ||
            p.startsWith('extensions/') ||
            p.startsWith('prompts/') ||
            p.startsWith('themes/'),
        )
      const rulesStep =
        hasPiPackagePayload || mcpStep ? buildRulesFallbackStep() : null
      if (hasPiPackagePayload) {
        const dest = `{{piRoot}}/${PACKAGE_FOLDER}/{{pluginName}}`
        steps.push(
          { type: 'copy-dir', to: dest },
          {
            type: 'register-json-array',
            path: '{{piRoot}}/settings.json',
            key: 'packages',
            value: dest,
          },
        )
      }
      if (mcpStep) steps.push(mcpStep)
      if (rulesStep) steps.push(rulesStep)
      return {
        method: steps.length > 0 ? 'partial' : 'unsupported',
        supported: steps.length > 0,
        ...(steps.length === 0 && {
          unsupportedReason: '插件不含 Pi 可用的 Skills、MCP 或 .pi/ 扩展组件',
        }),
        steps,
      }
    },
    async uninstall(ctx) {
      const safeName = assertSafePluginName(ctx.pluginName)
      const home = resolve(ctx.home)
      const defaultPiRoot = join(home, '.pi/agent')
      const piRoot = resolveEnvRoot(home, 'PI_CODING_AGENT_DIR', '.pi/agent')
      const pkgDir = join(piRoot, PACKAGE_FOLDER, safeName)
      const tildeRef = `~/.pi/agent/${PACKAGE_FOLDER}/${safeName}`
      const settingsPath = join(piRoot, 'settings.json')
      const overridePath = join(piRoot, 'AGENTS.override.md')
      const agentsPath = join(piRoot, 'AGENTS.md')

      const paths: string[] = []
      const warnings: string[] = []
      const removedItems: string[] = []
      let found = false

      let recordedMcpServers: string[] | undefined
      if (await pathExists(pkgDir)) {
        found = true
        paths.push(pkgDir)
        removedItems.push(`Pi 本地包 ${safeName}`)
        recordedMcpServers = await readRecordedPiMcpServers(pkgDir)
        if (!ctx.dryRun) {
          await rm(pkgDir, { recursive: true, force: true })
        }
      }

      try {
        const settings = parseJsoncObject(await readFile(settingsPath, 'utf8'))
        if (settings) {
          if (Array.isArray(settings.packages)) {
            const matchesEntry = (entry: unknown) => {
              const src = sourceOf(entry)
              if (!src) return false
              if (
                src === pkgDir ||
                (piRoot === defaultPiRoot && src === tildeRef)
              ) {
                return true
              }
              const expanded =
                src.startsWith('~/') || src.startsWith('~\\')
                  ? join(home, src.slice(2))
                  : resolve(piRoot, src)
              return resolve(expanded) === resolve(pkgDir)
            }
            const nextPackages = settings.packages.filter(
              (entry) => !matchesEntry(entry),
            )
            if (nextPackages.length !== settings.packages.length) {
              found = true
              paths.push(settingsPath)
              removedItems.push(`settings.json 注册项 ${safeName}`)
              if (!ctx.dryRun) {
                settings.packages = nextPackages
                await writeFile(
                  settingsPath,
                  `${JSON.stringify(settings, null, 2)}\n`,
                  'utf8',
                )
              }
            }
          }
        }
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined
        if (code !== 'ENOENT') {
          warnings.push(
            `无法解析 Pi 设置文件 ${settingsPath}，请手动检查其中的 packages 注册项`,
          )
        }
      }

      const blockResult = await removeInstructionBlockFromFiles(
        [overridePath, agentsPath],
        safeName,
        ctx.dryRun,
      )
      if (blockResult.found) {
        found = true
        paths.push(...blockResult.paths)
        removedItems.push(...blockResult.removedItems)
      }
      warnings.push(...blockResult.warnings)
      const mcpPath = join(piRoot, 'mcp.json')
      const mcpDisplayPath =
        piRoot === defaultPiRoot ? '~/.pi/agent/mcp.json' : mcpPath
      if (found && ctx.mode !== 'inspect' && (await pathExists(mcpPath))) {
        if (recordedMcpServers === undefined) {
          warnings.push(
            `如该插件曾拆包写入 ${mcpDisplayPath}，请按需手动检查并移除对应 MCP 项`,
          )
        } else if (recordedMcpServers.length > 0) {
          let pendingNames = recordedMcpServers
          try {
            const parsedMcp = parseJsoncObject(await readFile(mcpPath, 'utf8'))
            if (parsedMcp) {
              const servers = parsedMcp.mcpServers
              if (servers === undefined) {
                pendingNames = []
              } else if (
                servers &&
                typeof servers === 'object' &&
                !Array.isArray(servers)
              ) {
                pendingNames = recordedMcpServers.filter((name) =>
                  Object.hasOwn(servers, name),
                )
              }
            }
          } catch {
            // Keep recorded names when mcp.json cannot be parsed.
          }
          if (pendingNames.length > 0) {
            warnings.push(
              `该插件曾拆包写入 ${mcpDisplayPath}（${pendingNames.join('、')}），请按需手动检查并移除对应 MCP 项`,
            )
          }
        }
      }

      return { found, paths, warnings, removedItems }
    },
  },
  manage: {
    discoverRemote: discoverRemotePiPackages,
    readPlugins: readPlugins as (...args: never[]) => Promise<unknown>,
    planPlugins: planPlugins as (...args: never[]) => Promise<unknown>,
  },
})

export default piAdapter
