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
  encodeJson,
  skillNameFromMarkdown,
  sourceOf,
  type SkillResource,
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
      const overlay = source.platforms?.pi
      if (overlay) {
        for (const [rel, data] of Object.entries(overlay.files ?? {})) {
          files[rel] = data
        }
        for (const [rel, mode] of Object.entries(overlay.modes ?? {})) {
          modes[rel] = mode
        }
      }
      if ((source.mcps ?? []).length) {
        warnings.push(
          `${source.meta.name} → Pi：Pi 本地包不含 MCP，同步时将自动拆包写入 ~/.pi/agent/mcp.json`,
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
      const hasNativePayload =
        Object.keys(files).length > 0 || (source.mcps ?? []).length > 0
      if (hasNativePayload && !Object.hasOwn(files, MANIFEST_FILE)) {
        files[MANIFEST_FILE] = encodeJson({
          name: source.meta.name,
          version: source.meta.version ?? '1.0.0',
          ...(source.meta.description && {
            description: source.meta.description,
          }),
          keywords: ['pi-package'],
          pi: (source.skills ?? []).length ? { skills: ['./skills'] } : {},
        })
      }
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
      const rulesStep = hasSkills || mcpStep ? buildRulesFallbackStep() : null
      if (hasSkills || (mcpStep && rulesStep)) {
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
          unsupportedReason: '插件不含 Pi 可用的 Skills 或 MCP 组件',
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
    discoverRemote({ files, modes, helpers }) {
      const pkgPaths = Object.keys(files)
        .filter((p) => p === 'package.json' || p.endsWith('/package.json'))
        .sort(
          (a, b) =>
            a.split('/').length - b.split('/').length || a.localeCompare(b),
        )
      const found: Array<Record<string, unknown>> = []
      for (const pkgPath of pkgPaths) {
        const sourcePath =
          pkgPath === 'package.json'
            ? ''
            : pkgPath.slice(0, -'/package.json'.length)
        if (
          found.some(
            (existing) =>
              existing.sourcePath === '' ||
              sourcePath.startsWith(`${String(existing.sourcePath)}/`),
          )
        ) {
          continue
        }
        let pkg: Record<string, unknown>
        try {
          pkg = JSON.parse(helpers.toText(files[pkgPath])) as Record<
            string,
            unknown
          >
        } catch {
          continue
        }
        if (
          !pkg ||
          typeof pkg !== 'object' ||
          !pkg.pi ||
          typeof pkg.pi !== 'object'
        ) {
          continue
        }
        const piSection = pkg.pi as Record<string, unknown>
        const scopedFiles = sourcePath
          ? helpers.subtree(files, sourcePath)
          : files
        const scopedModes = sourcePath
          ? helpers.subtree(modes, sourcePath)
          : modes
        const id = String(
          pkg.name || sourcePath.split('/').pop() || 'pi-package',
        )
          .replace(/^@[^/]+\//, '')
          .replace(/[^a-zA-Z0-9._-]+/g, '-')
        const skillDirs = Array.isArray(piSection.skills)
          ? (piSection.skills as unknown[])
          : ['./skills']
        const components: SkillResource[] = []
        const normalizedFiles: Record<string, string> = {
          'plugin.json': encodeJson({
            $schema:
              'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: id,
            version: typeof pkg.version === 'string' ? pkg.version : '1.0.0',
            description:
              typeof pkg.description === 'string' ? pkg.description : id,
          }),
        }
        const normalizedModes: Record<string, number> = {}
        for (const rawDir of skillDirs) {
          if (typeof rawDir !== 'string') continue
          const dir = rawDir.replace(/^\.\//, '').replace(/\/$/, '')
          const prefix = dir ? `${dir}/` : ''
          for (const path of Object.keys(scopedFiles)) {
            if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md'))
              continue
            const skillFolder = path.slice(0, -'/SKILL.md'.length)
            const skillId = skillFolder.split('/').pop()
            if (!skillId) continue
            const subFiles = helpers.subtree(scopedFiles, skillFolder)
            const subModes = helpers.subtree(scopedModes, skillFolder)
            components.push({
              kind: 'skill',
              id: skillId,
              name: skillNameFromMarkdown(
                helpers.toText(subFiles['SKILL.md']),
                skillId,
              ),
              files: subFiles,
              ...(Object.keys(subModes).length && { modes: subModes }),
            })
            for (const [rel, data] of Object.entries(subFiles)) {
              normalizedFiles[`skills/${skillId}/${rel}`] = data
            }
            for (const [rel, mode] of Object.entries(subModes)) {
              normalizedModes[`skills/${skillId}/${rel}`] = mode
            }
          }
        }
        if (!components.length) continue
        found.push({
          kind: 'plugin',
          id,
          name: id,
          format: 'portable',
          files: normalizedFiles,
          ...(Object.keys(normalizedModes).length && {
            modes: normalizedModes,
          }),
          components,
          sourcePath,
        })
      }
      if (!found.length) return null
      return found.length === 1 ? found[0] : found
    },
    readPlugins: readPlugins as (...args: never[]) => Promise<unknown>,
    planPlugins: planPlugins as (...args: never[]) => Promise<unknown>,
  },
})

export default piAdapter
