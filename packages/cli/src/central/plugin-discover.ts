import type { PluginFormat, Resource, ResourceKind } from '@agentweave/protocol'
import { stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { errorCode, errorMessage } from '../errors.js'
import { readTree } from '../adapters/files.js'
import type { Tree } from '../adapters/types.js'
import { utf8Text, validateImport } from './validation.js'
import {
  findSkills,
  jsonAt,
  mcpResources,
  nativeManifestPaths,
  nativeManifests,
  pluginFromFiles,
  skillFromFiles,
  subtree,
  toText,
} from './plugin.js'

export function discoverResources(
  files: Tree['files'],
  modes: Record<string, number>,
  name: string,
  only?: ResourceKind,
  warnings?: string[],
): Resource[] {
  const resources: Resource[] = []
  const pluginFolders = new Set<string>()
  function inspect<T>(path: string, parse: () => T): T | undefined {
    try {
      return parse()
    } catch (error) {
      if (!warnings) throw error
      warnings.push(`${path}：${errorMessage(error)}`)
    }
  }
  function collect(resource: Resource, sourcePath: string, path = sourcePath) {
    const validated = inspect(path, () =>
      warnings ? validateImport(resource) : resource,
    )
    if (validated) resources.push({ ...validated, sourcePath })
  }
  if (!only || only === 'plugin') {
    const manifestPaths = Object.keys(files).sort((a, b) => a.length - b.length)
    for (const path of manifestPaths) {
      if (posix.basename(path) !== 'plugin.json') continue
      let directory = posix.dirname(path)
      if (
        nativeManifestPaths.includes(`${posix.basename(directory)}/plugin.json`)
      )
        directory = posix.dirname(directory)
      if (directory === '.') directory = ''
      if (only && directory) continue
      if (
        [...pluginFolders].some(
          (folder) =>
            !folder ||
            folder === directory ||
            directory.startsWith(`${folder}/`),
        )
      )
        continue
      const plugin = inspect(path, () => {
        try {
          return pluginFromFiles(
            subtree(files, directory),
            subtree(modes, directory),
            undefined,
            !!warnings,
          )
        } catch (error) {
          if (
            nativeManifestPaths.some(
              (manifest) => path === manifest || path.endsWith(`/${manifest}`),
            )
          )
            pluginFolders.add(directory)
          throw error
        }
      })
      if (!plugin) continue
      pluginFolders.add(directory)
      collect(plugin, directory, path)
    }
  }
  if ((!only || only === 'skill') && !pluginFolders.has('')) {
    const topSkill = inspect('SKILL.md', () =>
      skillFromFiles(files, modes, name),
    )
    if (topSkill) collect(topSkill, '', 'SKILL.md')
    else if (!only)
      for (const { directory, resource } of findSkills(files, modes, '')) {
        if (
          [...pluginFolders].some(
            (folder) =>
              directory === folder || directory.startsWith(`${folder}/`),
          )
        )
          continue
        collect(resource, directory, `${directory}/SKILL.md`)
      }
  }
  if (!pluginFolders.has('') && (!only || only === 'instructions')) {
    for (const path of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) {
      if (!Object.hasOwn(files, path) || (!only && path !== 'AGENTS.md'))
        continue
      const text = inspect(path, () =>
        warnings
          ? utf8Text(Buffer.from(files[path], 'base64'))
          : toText(files[path]),
      )
      if (text !== undefined)
        collect(
          { kind: 'instructions', id: 'agents', name: 'AGENTS.md', text },
          path,
        )
    }
  }
  if (!pluginFolders.has('') && (!only || only === 'mcp'))
    for (const path of ['mcp.json', '.mcp.json']) {
      inspect(path, () => {
        const document = jsonAt(files, path)
        if (!document) return
        for (const resource of mcpResources(
          document,
          undefined,
          warnings && ((message) => warnings.push(`${path}：${message}`)),
        ))
          resources.push({ ...resource, sourcePath: path })
      })
    }
  return resources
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
      ? format === 'portable' || format === 'pi'
        ? []
        : [
            ...nativeManifests[format],
            ...(format === 'copilot' ? nativeManifests.claude : []),
          ]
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
