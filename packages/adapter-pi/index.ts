import type { UnifiedAdapter } from '@agentweave/core'
import {
  MANIFEST_FILE,
  PACKAGE_FOLDER,
  encodeJson,
  skillNameFromMarkdown,
  type SkillResource,
} from './shared.js'
import { planPlugins, readPlugins } from './runtime.js'

/**
 * Pi 外部平台插件驱动（TypeScript 原生编写，pluginSupport: "partial"）
 *
 * - Skills：转换并安装为 Pi 本地包（~/.pi/agent/agentweave-packages/ + settings.json）
 * - MCP：不纳入本地包，交由 AgentWeave 核心或独立安装器写入 ~/.pi/agent/mcp.json
 */
const piAdapter = {
  apiVersion: 1,
  id: 'pi',
  name: 'Pi',
  root: '~/.pi/agent',
  platformVersion: '>=0.1.0',
  usesSharedSkills: true,
  skills: '~/.pi/agent/skills',
  flatSkills: true,
  instructions: '~/.pi/agent/AGENTS.md',
  mcp: {
    path: '~/.pi/agent/mcp.json',
    key: 'mcpServers',
    format: 'jsonc',
    variant: 'standard',
  },
  detectCommands: ['pi'],
  privateDir: '.pi',
  pluginSupport: 'partial',

  compile(source) {
    const files: Record<string, string> = {}
    const modes: Record<string, number> = {}
    const warnings: string[] = []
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
    if (!Object.hasOwn(files, MANIFEST_FILE)) {
      files[MANIFEST_FILE] = encodeJson({
        name: source.meta.name,
        version: source.meta.version ?? '1.0.0',
        ...(source.meta.description && {
          description: source.meta.description,
        }),
        keywords: ['pi-package'],
        pi: { skills: ['./skills'] },
      })
    }
    return {
      tree: Object.keys(modes).length ? { files, modes } : { files },
      warnings,
    }
  },

  buildInstallPlan({ source, buildMcpStep }) {
    const steps = []
    if (source.skills?.length) {
      const dest = `~/.pi/agent/${PACKAGE_FOLDER}/{{pluginName}}`
      steps.push(
        { type: 'copy-dir' as const, to: dest },
        {
          type: 'register-json-array' as const,
          path: '~/.pi/agent/settings.json',
          key: 'packages',
          value: dest,
        },
      )
    }
    const mcpStep = buildMcpStep()
    if (mcpStep) steps.push(mcpStep)
    return {
      method: 'partial',
      supported: steps.length > 0,
      ...(steps.length === 0 && {
        unsupportedReason: '插件不含 Pi 可用的 Skills 或 MCP 组件',
      }),
      steps,
    }
  },

  discoverPlugin({ files, modes, helpers }) {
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
      const id = String(pkg.name || sourcePath.split('/').pop() || 'pi-package')
        .replace(/^@[^/]+\//, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
      const skillDirs = Array.isArray(piSection.skills)
        ? (piSection.skills as unknown[])
        : ['./skills']
      const components: SkillResource[] = []
      const normalizedFiles: Record<string, string> = {
        'plugin.json': encodeJson({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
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
          if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md')) continue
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
        ...(Object.keys(normalizedModes).length && { modes: normalizedModes }),
        components,
        sourcePath,
      })
    }
    if (!found.length) return null
    return found.length === 1 ? found[0] : found
  },
} satisfies UnifiedAdapter

export default {
  ...piAdapter,
  readPlugins,
  planPlugins,
}
