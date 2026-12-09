import { installedTarget } from './installed.js'
import { errorCode } from '../errors.js'
import {
  expandHomePath,
  hasRuntimePluginDriver,
  loadExternalAdapters,
} from './external/external.js'
import { mcpTransports } from './mcp/mcp-format.js'
import type { McpLocation, NativeTarget, TargetConfig } from './types.js'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export const UNIVERSAL_SKILLS_REL = '.agents/skills'

function envDirectory(home: string, variable: string, fallback: string) {
  const configured =
    home === resolve(homedir()) ? process.env[variable] : undefined
  return configured && isAbsolute(configured)
    ? configured
    : resolve(home, fallback)
}

async function exists(path: string) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR')
      return false
    throw error
  }
}

function mcp(
  path: string,
  key = 'mcpServers',
  format: McpLocation['format'] = 'jsonc',
  variant = 'standard',
): McpLocation {
  return { path, key, format, variant }
}

export async function resolveTargets({
  home = homedir(),
  repositoryRoot,
}: { home?: string; repositoryRoot?: string } = {}): Promise<NativeTarget[]> {
  home = resolve(home)
  const codex = envDirectory(home, 'CODEX_HOME', '.codex')
  const claude = envDirectory(home, 'CLAUDE_CONFIG_DIR', '.claude')
  const cursor = join(home, '.cursor')
  const gemini = join(home, '.gemini')
  const antigravity =
    (await exists(join(gemini, 'antigravity/skills'))) &&
    !(await exists(join(gemini, 'config/.migrated'))) &&
    !(await exists(join(gemini, 'config/skills')))
      ? join(gemini, 'antigravity')
      : join(gemini, 'config')
  const universal = join(home, UNIVERSAL_SKILLS_REL)

  const builtinConfigs: TargetConfig[] = [
    {
      id: 'codex',
      name: 'Codex',
      root: codex,
      builtin: true,
      usesSharedSkills: true,
      skills: universal,
      instructions: join(codex, 'AGENTS.md'),
      instructionsPaths: [
        join(codex, 'AGENTS.override.md'),
        join(codex, 'AGENTS.md'),
      ],
      mcp: mcp(join(codex, 'config.toml'), 'mcp_servers', 'toml', 'codex'),
      plugin: { kind: 'codex', root: codex },
    },
    {
      id: 'claude',
      name: 'Claude Code',
      root: claude,
      builtin: true,
      instructions: join(claude, 'CLAUDE.md'),
      mcp: mcp(
        claude === join(home, '.claude')
          ? join(home, '.claude.json')
          : join(claude, '.claude.json'),
        'mcpServers',
        'jsonc',
        'claude',
      ),
      plugin: { kind: 'claude', root: claude },
    },
    {
      id: 'cursor',
      name: 'Cursor',
      root: cursor,
      builtin: true,
      usesSharedSkills: true,
      skills: universal,
      privateSkills: join(cursor, 'skills'),
      sharedSkills: [join(claude, 'skills'), join(codex, 'skills')],
      instructions: join(cursor, 'rules/agentweave.mdc'),
      mcp: mcp(join(cursor, 'mcp.json'), 'mcpServers', 'jsonc', 'cursor'),
      plugin: { kind: 'cursor', root: join(cursor, 'plugins/local') },
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      root: antigravity,
      builtin: true,
      instructions: join(gemini, 'GEMINI.md'),
      mcp: mcp(
        join(antigravity, 'mcp_config.json'),
        'mcpServers',
        'jsonc',
        'antigravity',
      ),
      plugin: { kind: 'antigravity', root: join(antigravity, 'plugins') },
    },
  ]

  const externalAdapters = await loadExternalAdapters(repositoryRoot)
  const externalConfigs: TargetConfig[] = externalAdapters.map(
    ({ config: adapter, pluginDriver }) => {
      const root = expandHomePath(home, adapter.root)
      const privateSkills = adapter.skills
        ? expandHomePath(home, adapter.skills)
        : join(root, 'skills')
      const usesSharedSkills = adapter.usesSharedSkills === true
      const hasRuntimeDriver = hasRuntimePluginDriver(pluginDriver)
      const instructionPaths = adapter.instructions
        ? (Array.isArray(adapter.instructions)
            ? adapter.instructions
            : [adapter.instructions]
          ).map((item) => expandHomePath(home, item))
        : undefined
      return {
        id: adapter.id,
        name: adapter.name,
        root,
        builtin: false,
        pluginSupport: hasRuntimeDriver
          ? (pluginDriver.pluginSupport ??
            (adapter.pluginSupport && adapter.pluginSupport !== 'none'
              ? adapter.pluginSupport
              : 'partial'))
          : adapter.pluginSpec
            ? 'full'
            : 'none',
        usesSharedSkills,
        skills: usesSharedSkills ? universal : privateSkills,
        ...(usesSharedSkills &&
          resolve(privateSkills) !== universal && { privateSkills }),
        ...(adapter.flatSkills && { flatSkills: true }),
        ...(instructionPaths?.length && {
          instructions: instructionPaths[0],
          instructionsPaths: instructionPaths,
        }),
        ...(adapter.instructionsLimit !== undefined && {
          instructionsLimit: adapter.instructionsLimit,
        }),
        ...(adapter.instructionsBlockId && {
          instructionsBlockId: adapter.instructionsBlockId,
        }),
        ...(adapter.privateDir && { privateDir: adapter.privateDir }),
        ...(adapter.mcp && {
          mcp: mcp(
            expandHomePath(home, adapter.mcp.path),
            adapter.mcp.key ?? 'mcpServers',
            adapter.mcp.format ?? 'jsonc',
            adapter.mcp.variant ?? 'standard',
          ),
        }),
        ...(!hasRuntimeDriver &&
          adapter.pluginSpec && {
            plugin: {
              kind: 'custom' as const,
              root: expandHomePath(home, adapter.pluginSpec.installDir),
              spec: {
                ...adapter.pluginSpec,
                ...(adapter.privateDir &&
                  !adapter.pluginSpec.privateDir && {
                    privateDir: adapter.privateDir,
                  }),
              },
            },
          }),
        ...(pluginDriver && { pluginDriver }),
        adapterConfig: adapter,
        detectCommands: adapter.detectCommands,
        detectPaths: adapter.detectPaths,
      }
    },
  )

  const configs = [...builtinConfigs, ...externalConfigs]
  return Promise.all(
    configs.map(async (target) => {
      const path = target.skills ?? join(target.root, 'skills')
      const detected = await installedTarget(
        target.id,
        home,
        target.builtin === false
          ? {
              root: target.root,
              detectCommands: target.detectCommands,
              detectPaths: target.detectPaths,
            }
          : undefined,
      )
      return {
        ...target,
        home,
        skills: path,
        detected,
        pluginSupport: target.plugin
          ? ('full' as const)
          : (target.pluginSupport ?? ('none' as const)),
        sharedSkills: target.sharedSkills ?? [],
        mcpTransports: target.mcp && mcpTransports(target.mcp.variant),
        instructionsPaths:
          target.instructionsPaths ??
          (target.instructions ? [target.instructions] : undefined),
        kinds: (['skill', 'mcp', 'instructions', 'plugin'] as const).filter(
          (kind) =>
            kind === 'skill' ||
            (kind === 'plugin'
              ? Boolean(
                  target.plugin || hasRuntimePluginDriver(target.pluginDriver),
                )
              : Boolean(target[kind])),
        ),
      }
    }),
  )
}

export function targetFor(targets: NativeTarget[], id: string) {
  const target = targets.find((candidate) => candidate.id === id)
  if (!target) throw new Error(`未知 Agent：${id}`)
  return target
}
