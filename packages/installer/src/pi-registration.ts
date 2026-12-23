import { resolveEnvRoot } from '@agentweave/protocol/node'
import { lstat, readFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isRecord } from './json.js'

// Pi 的独立安装器用固定目录，管理端的老版本使用 <id>-<摘要>。
export async function piRegistration(
  entries: unknown[],
  home: string,
  plugin: string,
  destination: string,
) {
  const root = resolveEnvRoot(home, 'PI_CODING_AGENT_DIR', '.pi/agent')
  const result: unknown[] = []
  let found = false
  let replaced = false
  let options: Record<string, unknown> | undefined
  let index = -1
  for (const entry of entries) {
    const source = isRecord(entry) ? entry.source : entry
    if (typeof source !== 'string') {
      result.push(entry)
      continue
    }
    const path = /^~[\\/]/u.test(source)
      ? resolve(home, source.slice(2))
      : resolve(root, source)
    if (relative(dirname(destination), dirname(path)) !== '') {
      result.push(entry)
      continue
    }
    if (relative(destination, path) !== '') {
      const name = basename(path)
      if (
        !name.startsWith(plugin + '-') ||
        !/^[a-f0-9]{16}$/u.test(name.slice(plugin.length + 1))
      ) {
        result.push(entry)
        continue
      }
      if (!(await managedPackage(path, plugin))) {
        result.push(entry)
        continue
      }
      replaced = true
    }
    if (isRecord(entry)) {
      if (options)
        throw new Error(
          'Pi 存在多条带选项的同名注册，请先检查 settings.json 中的 packages。',
        )
      options = entry
    }
    if (!found) index = result.length
    found = true
  }
  result.splice(
    found ? index : result.length,
    0,
    options ? { ...options, source: destination } : destination,
  )
  return { packages: result, replaced }
}

async function managedPackage(path: string, id: string) {
  const marker = join(path, '.agentweave-package.json')
  try {
    if (!(await lstat(path)).isDirectory() || !(await lstat(marker)).isFile())
      return false
    const meta: unknown = JSON.parse(await readFile(marker, 'utf8'))
    return isRecord(meta) && meta.id === id
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}
