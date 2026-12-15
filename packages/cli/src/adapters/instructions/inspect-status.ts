import type { PluginInstructionBlockStatus } from '@agentweave/protocol'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { hasRuntimePluginDriver } from '../external/external.js'
import { optional } from '../files.js'
import { readPlugins } from '../plugin/plugins.js'
import type { NativeTarget } from '../types.js'

export async function readInstalledPluginStatusMap(
  target: NativeTarget,
): Promise<Map<string, Exclude<PluginInstructionBlockStatus, 'orphaned'>>> {
  type Status = Exclude<PluginInstructionBlockStatus, 'orphaned'>
  const statusMap = new Map<string, Status>()
  const record = (id: string, status: Status) => {
    const key = id.toLowerCase()
    const current = statusMap.get(key)
    if (!current || status === 'installed') {
      statusMap.set(key, status)
    }
  }

  // Fallback registry check for Codex / Claude so registered plugins without local cache are never falsely flagged as orphaned.
  if (target.plugin?.kind === 'codex') {
    try {
      const raw = await readFile(
        join(target.plugin.root, 'config.toml'),
        'utf8',
      )
      const parsed = parseToml(raw) as Record<string, unknown>
      const plugins = parsed.plugins
      if (plugins && typeof plugins === 'object' && !Array.isArray(plugins)) {
        for (const [nativeId, data] of Object.entries(plugins)) {
          const [id] = nativeId.split('@')
          if (!id) continue
          const enabled =
            !data ||
            typeof data !== 'object' ||
            (data as Record<string, unknown>).enabled !== false
          record(id, enabled ? 'installed' : 'disabled')
        }
      }
    } catch {
      // Missing or unreadable config.toml.
    }
  } else if (target.plugin?.kind === 'claude') {
    try {
      const raw = await readFile(
        join(target.plugin.root, 'plugins/installed_plugins.json'),
        'utf8',
      )
      const parsed = JSON.parse(raw) as Record<string, unknown>
      let enabledMap: Record<string, unknown> = {}
      try {
        const settingsRaw = await readFile(
          join(target.plugin.root, 'settings.json'),
          'utf8',
        )
        const settings = JSON.parse(settingsRaw) as Record<string, unknown>
        if (
          settings.enabledPlugins &&
          typeof settings.enabledPlugins === 'object' &&
          !Array.isArray(settings.enabledPlugins)
        ) {
          enabledMap = settings.enabledPlugins as Record<string, unknown>
        }
      } catch {
        // Optional settings.json.
      }
      const plugins = parsed.plugins
      if (plugins && typeof plugins === 'object' && !Array.isArray(plugins)) {
        for (const [nativeId, versions] of Object.entries(plugins)) {
          if (!Array.isArray(versions)) continue
          const hasUser = versions.some(
            (item) =>
              item &&
              typeof item === 'object' &&
              (item as Record<string, unknown>).scope === 'user',
          )
          if (!hasUser) continue
          const [id] = nativeId.split('@')
          if (!id) continue
          const enabled = enabledMap[nativeId] !== false
          record(id, enabled ? 'installed' : 'disabled')
        }
      }
    } catch {
      // Missing or unreadable installed_plugins.json.
    }
  }

  const linkRoot =
    target.plugin && !['codex', 'claude'].includes(target.plugin.kind)
      ? target.plugin.root
      : target.id === 'pi'
        ? join(target.root, 'agentweave-packages')
        : null
  if (linkRoot) {
    const entries = await optional(
      (p) => readdir(p, { withFileTypes: true }),
      linkRoot,
    )
    for (const item of entries ?? []) {
      if (!item.isSymbolicLink()) continue
      record(
        target.id === 'pi'
          ? item.name.replace(/-[a-f0-9]{16}$/u, '')
          : item.name,
        'unverified',
      )
    }
  }
  if (!target.plugin && !hasRuntimePluginDriver(target.pluginDriver)) {
    return statusMap
  }
  try {
    const snapshot = await readPlugins(target)
    for (const entry of snapshot.entries) {
      const enabled = 'enabled' in entry ? entry.enabled !== false : true
      record(entry.resource.id, enabled ? 'installed' : 'disabled')
    }
  } catch {
    // If plugin snapshot cannot be read, keep whatever registry entries were found.
  }
  return statusMap
}
