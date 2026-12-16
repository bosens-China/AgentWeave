import { FIXED_SOURCE_PATHS, platformFolderFor } from '../config.js'
import { encodeBase64, encodeJson } from './source-common.js'
import type { CoreTree, PluginSource } from '../types.js'

export function serializePluginSource(source: PluginSource): CoreTree {
  const files: Record<string, string> = {}
  const modes: Record<string, number> = {}
  const { meta } = source

  const manifest: Record<string, unknown> = {
    name: meta.name,
    ...(meta.version && { version: meta.version }),
    ...(meta.protocolVersion !== undefined && {
      protocolVersion: meta.protocolVersion,
    }),
    ...(meta.agentweave && { agentweave: meta.agentweave }),
    ...(meta.description && { description: meta.description }),
    ...(meta.displayName && { displayName: meta.displayName }),
    ...(meta.author && { author: meta.author }),
    ...(meta.homepage && { homepage: meta.homepage }),
    ...(meta.repository && { repository: meta.repository }),
    ...(meta.license && { license: meta.license }),
    ...(meta.keywords && { keywords: meta.keywords }),
    ...(meta.logo && { logo: meta.logo }),
    ...(meta.category && { category: meta.category }),
    ...(meta.suggestedPrompts && { suggestedPrompts: meta.suggestedPrompts }),
    ...(meta.extra ?? {}),
  }
  files[FIXED_SOURCE_PATHS.manifest] = encodeJson(manifest)

  if (!source.config.rules.fallbackToInstructions) {
    files['agentweave.config.json'] = encodeJson({ rules: false })
  }

  for (const skill of source.skills) {
    const prefix = `${FIXED_SOURCE_PATHS.skills}/${skill.id}/`
    for (const [rel, data] of Object.entries(skill.files)) {
      files[`${prefix}${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(skill.modes ?? {})) {
      modes[`${prefix}${rel}`] = mode
    }
  }

  if (source.mcps.length) {
    files[FIXED_SOURCE_PATHS.mcp] = encodeJson({
      mcpServers: Object.fromEntries(
        source.mcps.map((entry) => [entry.id, entry.config]),
      ),
    })
  }

  for (const agent of source.agents) {
    files[`${FIXED_SOURCE_PATHS.agents}/${agent.filename}`] = encodeBase64(
      agent.content,
    )
  }

  for (const rule of source.rules) {
    files[`${FIXED_SOURCE_PATHS.rules}/${rule.filename}`] = encodeBase64(
      rule.content,
    )
  }

  if (source.hooks && Object.keys(source.hooks.hooks).length) {
    files[FIXED_SOURCE_PATHS.hooks] = encodeJson(source.hooks)
  }

  for (const [targetId, extra] of Object.entries(source.platforms)) {
    const folder = platformFolderFor(targetId)
    for (const [rel, data] of Object.entries(extra.files)) {
      files[`${folder}/${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(extra.modes ?? {})) {
      modes[`${folder}/${rel}`] = mode
    }
  }

  if (source.assets) {
    for (const [rel, data] of Object.entries(source.assets.files)) {
      if (!Object.hasOwn(files, rel)) files[rel] = data
    }
    for (const [rel, mode] of Object.entries(source.assets.modes ?? {})) {
      if (!Object.hasOwn(modes, rel)) modes[rel] = mode
    }
  }

  if (source.runtimeFiles) {
    for (const [rel, data] of Object.entries(source.runtimeFiles.files)) {
      files[`.agentweave-runtime/${rel}`] = data
    }
    for (const [rel, mode] of Object.entries(source.runtimeFiles.modes ?? {})) {
      modes[`.agentweave-runtime/${rel}`] = mode
    }
  }

  return Object.keys(modes).length ? { files, modes } : { files }
}
