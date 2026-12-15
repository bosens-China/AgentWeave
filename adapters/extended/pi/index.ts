import {
  ADAPTER_API_VERSION,
  definePlatformAdapter,
  type BuildInstallStep,
} from '@agentweave/protocol'
import {
  assertSafePluginName,
  pathExists,
  removeInstructionBlockFromFiles,
} from '@agentweave/protocol/node'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { planPlugins, readPlugins } from './runtime.js'
import {
  MANIFEST_FILE,
  PACKAGE_FOLDER,
  completePiPackage,
  discoverRemotePiPackages,
  sourceOf,
} from './shared.js'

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
    instructions: '~/.pi/agent/AGENTS.md',
    mcp: {
      path: '~/.pi/agent/mcp.json',
      key: 'mcpServers',
      format: 'jsonc',
      variant: 'standard',
    },
  },
  resolvePaths(home) {
    const resolvedHome = resolve(home)
    const root = join(resolvedHome, '.pi/agent')
    return {
      root,
      skills: join(resolvedHome, '.agents/skills'),
      usesSharedSkills: true,
      privateSkills: join(root, 'skills'),
      flatSkills: true,
      instructions: join(root, 'AGENTS.md'),
      mcp: {
        path: join(root, 'mcp.json'),
        key: 'mcpServers',
        format: 'jsonc',
        variant: 'standard',
      },
    }
  },
  build: {
    privateDir: '.pi',
    compile(source) {
      const files: Record<string, string> = {}
      const modes: Record<string, number> = {}
      const warnings: string[] = [...(source.warnings ?? [])]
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
      if ((source.mcps ?? []).length) {
        warnings.push(
          `${source.meta.name} → Pi：Pi 本地包不含 MCP，同步时将自动拆包写入 ~/.pi/agent/mcp.json`,
        )
      }
      if ((source.agents ?? []).length) {
        warnings.push(
          `${source.meta.name} → Pi：该平台不支持插件子智能体，已跳过 ${source.agents.length} 项`,
        )
      }
      if (source.hooks && Object.keys(source.hooks.hooks ?? {}).length) {
        warnings.push(
          `${source.meta.name} → Pi：该平台不支持声明式 hooks.json（如需运行期拦截请提供 .pi/extensions/ 扩展）`,
        )
      }
      if ((source.rules ?? []).length) {
        const fallback = source.config?.rules?.fallbackToInstructions !== false
        const ruleNames = source.rules.map((r) => r.filename).join('、')
        warnings.push(
          fallback
            ? `${source.meta.name} → Pi：该平台不支持插件级规则，插件包不含 rules（${ruleNames}），将在安装时写入全局规则区块`
            : `${source.meta.name} → Pi：该平台不支持插件级规则，构建产物不会包含 rules（${ruleNames}）`,
        )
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
        const dest = `~/.pi/agent/${PACKAGE_FOLDER}/{{pluginName}}`
        steps.push(
          { type: 'copy-dir', to: dest },
          {
            type: 'register-json-array',
            path: '~/.pi/agent/settings.json',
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
      const piRoot = join(home, '.pi/agent')
      const pkgDir = join(piRoot, PACKAGE_FOLDER, safeName)
      const tildeRef = `~/.pi/agent/${PACKAGE_FOLDER}/${safeName}`
      const settingsPath = join(piRoot, 'settings.json')
      const agentsPath = join(piRoot, 'AGENTS.md')

      const paths: string[] = []
      const warnings: string[] = []
      const removedItems: string[] = []
      let found = false

      if (await pathExists(pkgDir)) {
        found = true
        paths.push(pkgDir)
        removedItems.push(`Pi 本地包 ${safeName}`)
        if (!ctx.dryRun) {
          await rm(pkgDir, { recursive: true, force: true })
        }
      }

      try {
        const raw = await readFile(settingsPath, 'utf8')
        const cleaned = raw
          .replace(/^\uFEFF/u, '')
          .replace(
            /("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu,
            (m, str: string) => str ?? '',
          )
          .replace(/,\s*([}\]])/gu, '$1')
        const parsed = JSON.parse(cleaned) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const settings = parsed as Record<string, unknown>
          if (Array.isArray(settings.packages)) {
            const matchesEntry = (entry: unknown) => {
              const src = sourceOf(entry)
              if (!src) return false
              if (src === tildeRef || src === pkgDir) return true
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
        [agentsPath],
        safeName,
        ctx.dryRun,
      )
      if (blockResult.found) {
        found = true
        paths.push(...blockResult.paths)
        removedItems.push(...blockResult.removedItems)
      }
      warnings.push(...blockResult.warnings)
      if (found && (await pathExists(join(piRoot, 'mcp.json')))) {
        warnings.push(
          '如该插件曾拆包写入 ~/.pi/agent/mcp.json，请按需手动检查并移除对应 MCP 项',
        )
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
