import { PLATFORM_ADAPTERS } from '@agentweave/adapters'
import type { PlatformAdapter } from '@agentweave/protocol'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  expandHomePath,
  hasRuntimePluginDriver,
  loadExternalAdapters,
} from './external/external.js'
import { installedTarget } from './installed.js'
import { mcpTransports } from './mcp/mcp-format.js'
import type {
  ExternalPluginDriver,
  McpLocation,
  NativeTarget,
  TargetConfig,
} from './types.js'

export const UNIVERSAL_SKILLS_REL = '.agents/skills'

function mcp(
  path: string,
  key = 'mcpServers',
  format: McpLocation['format'] = 'jsonc',
  variant = 'standard',
): McpLocation {
  return { path, key, format, variant }
}

async function resolvePlatformTargetConfig(
  adapter: PlatformAdapter,
  home: string,
  universal: string,
): Promise<TargetConfig> {
  const resolved = adapter.resolvePaths
    ? await adapter.resolvePaths(home)
    : {
        ...adapter.paths,
        root: expandHomePath(home, adapter.paths.root),
        ...(adapter.paths.skills && {
          skills: expandHomePath(home, adapter.paths.skills),
        }),
        ...(adapter.paths.privateSkills && {
          privateSkills: expandHomePath(home, adapter.paths.privateSkills),
        }),
        ...(adapter.paths.sharedSkills && {
          sharedSkills: adapter.paths.sharedSkills.map((p) =>
            expandHomePath(home, p),
          ),
        }),
        ...(adapter.paths.instructions && {
          instructions: Array.isArray(adapter.paths.instructions)
            ? adapter.paths.instructions.map((p) => expandHomePath(home, p))
            : expandHomePath(home, adapter.paths.instructions),
        }),
        ...(adapter.paths.mcp && {
          mcp: {
            ...adapter.paths.mcp,
            path: expandHomePath(home, adapter.paths.mcp.path),
          },
        }),
        ...(adapter.paths.pluginDir && {
          pluginDir: expandHomePath(home, adapter.paths.pluginDir),
        }),
      }

  const instructionList = resolved.instructions
    ? Array.isArray(resolved.instructions)
      ? resolved.instructions
      : [resolved.instructions]
    : undefined
  const usesSharedSkills = resolved.usesSharedSkills === true
  const privateSkills = resolved.privateSkills
    ? resolved.privateSkills
    : usesSharedSkills
      ? undefined
      : (resolved.skills ?? join(resolved.root, 'skills'))

  const pluginDriver: ExternalPluginDriver | undefined =
    adapter.manage?.readPlugins ||
    adapter.manage?.planPlugins ||
    adapter.manage?.discoverRemote
      ? {
          ...((adapter.installer?.support === 'full' ||
            adapter.installer?.support === 'partial') && {
            pluginSupport: adapter.installer.support,
          }),
          ...(adapter.manage.readPlugins && {
            readPlugins: adapter.manage
              .readPlugins as ExternalPluginDriver['readPlugins'],
          }),
          ...(adapter.manage.planPlugins && {
            planPlugins: adapter.manage
              .planPlugins as ExternalPluginDriver['planPlugins'],
          }),
          ...(adapter.manage.discoverRemote && {
            discoverPlugin: adapter.manage
              .discoverRemote as ExternalPluginDriver['discoverPlugin'],
          }),
        }
      : undefined
  const hasRuntimeDriver = hasRuntimePluginDriver(pluginDriver)

  const nativeKind = adapter.manage?.nativePluginKind
  const plugin: TargetConfig['plugin'] = nativeKind
    ? {
        kind: nativeKind,
        root: resolved.pluginDir ?? resolved.root,
      }
    : !hasRuntimeDriver && adapter.build?.pluginSpec?.installDir
      ? {
          kind: 'custom',
          root: expandHomePath(home, adapter.build.pluginSpec.installDir),
          spec: {
            ...adapter.build.pluginSpec,
            ...(adapter.build.privateDir &&
              !adapter.build.pluginSpec.privateDir && {
                privateDir: adapter.build.privateDir,
              }),
          },
        }
      : undefined

  return {
    id: adapter.id,
    name: adapter.name,
    root: resolved.root,
    builtin: true,
    pluginSupport: plugin
      ? 'full'
      : hasRuntimeDriver
        ? (adapter.installer?.support ?? 'partial')
        : 'none',
    usesSharedSkills,
    skills: usesSharedSkills
      ? universal
      : (resolved.skills ?? join(resolved.root, 'skills')),
    ...(usesSharedSkills &&
      privateSkills &&
      resolve(privateSkills) !== universal && { privateSkills }),
    ...(resolved.sharedSkills?.length && {
      sharedSkills: resolved.sharedSkills,
    }),
    ...(resolved.flatSkills && { flatSkills: true }),
    ...(instructionList?.length && {
      instructions: instructionList[instructionList.length - 1],
      ...(instructionList.length > 1 && {
        instructionsPaths: instructionList,
      }),
    }),
    ...(resolved.instructionsLimit !== undefined && {
      instructionsLimit: resolved.instructionsLimit,
    }),
    ...(resolved.instructionsBlockId && {
      instructionsBlockId: resolved.instructionsBlockId,
    }),
    ...(adapter.build?.privateDir && { privateDir: adapter.build.privateDir }),
    ...(resolved.mcp && {
      mcp: mcp(
        resolved.mcp.path,
        resolved.mcp.key ?? 'mcpServers',
        resolved.mcp.format ?? 'jsonc',
        resolved.mcp.variant ?? 'standard',
      ),
    }),
    ...(plugin && { plugin }),
    ...(pluginDriver && { pluginDriver }),
    detectCommands: adapter.detect?.commands,
    detectPaths: adapter.detect?.paths,
  }
}

export async function resolveTargets({
  home = homedir(),
  repositoryRoot,
}: { home?: string; repositoryRoot?: string } = {}): Promise<NativeTarget[]> {
  home = resolve(home)
  const universal = join(home, UNIVERSAL_SKILLS_REL)

  const builtinConfigs: TargetConfig[] = await Promise.all(
    PLATFORM_ADAPTERS.map((adapter) =>
      resolvePlatformTargetConfig(adapter, home, universal),
    ),
  )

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
          instructions: instructionPaths[instructionPaths.length - 1],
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

  const mergedById = new Map<string, TargetConfig>()
  for (const config of builtinConfigs) mergedById.set(config.id, config)
  for (const config of externalConfigs) mergedById.set(config.id, config)
  const configs = [...mergedById.values()]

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
          : target.detectCommands?.length
            ? {
                root: target.root,
                detectCommands: target.detectCommands,
                builtinAppLookup: true,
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
