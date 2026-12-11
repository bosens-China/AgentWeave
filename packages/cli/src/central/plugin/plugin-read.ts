import {
  createPortablePluginManifest,
  encodeJson,
  extractSkillEntries,
} from '@agentweave/core'
import type { PluginFormat, Resource } from '@agentweave/protocol'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode } from '../../errors.js'
import { readTree } from '../../adapters/files.js'
import type { Tree } from '../../adapters/types.js'
import {
  nativeManifests,
  nativeManifestPaths,
  pluginFromFiles,
  pluginFromFilesWithSpec,
  subtree,
  toText,
} from './plugin.js'
import {
  collectExternalPrivateDirs,
  mergeDiscoverAdapters,
  type ExternalDiscoverAdapter,
} from './plugin-discover-helpers.js'

export function parsePluginWithAdapters(
  files: Tree['files'],
  modes: Record<string, number> = {},
  expectedFormat?: PluginFormat,
  validate = false,
  externalAdapters: ExternalDiscoverAdapter[] = [],
): Resource | null {
  const effectiveAdapters = mergeDiscoverAdapters(externalAdapters)
  const extraPrivateDirs = collectExternalPrivateDirs(effectiveAdapters)
  const builtin = pluginFromFiles(
    files,
    modes,
    expectedFormat,
    validate,
    extraPrivateDirs,
  )
  if (builtin) return builtin
  for (const adapter of effectiveAdapters) {
    if (adapter.config.pluginSpec) {
      const parsed = pluginFromFilesWithSpec(
        files,
        modes,
        adapter.config.pluginSpec,
        validate,
      )
      if (parsed) return parsed
    }
    if (adapter.pluginDriver?.discoverPlugin) {
      const discovered = adapter.pluginDriver.discoverPlugin({
        files,
        modes,
        helpers: {
          toText,
          subtree,
          encodeJson,
          extractSkills: extractSkillEntries,
          createPortableManifest: createPortablePluginManifest,
        },
      })
      const first = Array.isArray(discovered) ? discovered[0] : discovered
      if (first) return first
    }
  }
  return null
}

async function optionalFile(path: string) {
  try {
    const status = await stat(path)
    return status.isFile()
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
    return false
  }
}

export async function readPlugin(
  directory: string,
  {
    format,
    validate = false,
  }: { format?: PluginFormat; validate?: boolean } = {},
) {
  const paths = [
    'plugin.json',
    ...(format
      ? format === 'portable'
        ? []
        : [...nativeManifests[format]]
      : nativeManifestPaths),
  ]
  if (
    !(
      await Promise.all(
        paths.map((path) => optionalFile(join(directory, path))),
      )
    ).some(Boolean)
  )
    return null
  const { files, modes } = await readTree(directory, {
    maxFiles: Infinity,
  })
  return pluginFromFiles(files, modes, format, validate)
}
