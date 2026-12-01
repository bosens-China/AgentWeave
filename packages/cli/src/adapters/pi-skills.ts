import type { Resource } from '@agentweave/protocol'
import { join, posix } from 'node:path'
import { discoverResources } from '../central/plugin.js'
import { object } from './files.js'
import type { Tree } from './types.js'

function includesSkill(path: string, pattern: unknown) {
  if (typeof pattern !== 'string') return false
  const directory = posix.dirname(path)
  const location = pattern.replace(/^\.\//u, '').replace(/\/$/u, '')
  return (
    path === location ||
    directory === location ||
    path.startsWith(`${location}/`) ||
    posix.matchesGlob(path, location) ||
    posix.matchesGlob(directory, location)
  )
}

function registrationLoads(path: string, root: string, declaration: unknown) {
  if (!object(declaration)) return true
  const { skills, autoload } = declaration
  if (skills === undefined) return autoload !== false
  if (
    !Array.isArray(skills) ||
    !skills.length ||
    !skills.every((p) => typeof p === 'string')
  )
    return false
  const folder = posix.dirname(path)
  const exact = [
    path,
    folder,
    join(root, path).replaceAll('\\', '/'),
    join(root, folder).replaceAll('\\', '/'),
  ]
  const names = [...exact, posix.basename(folder), 'SKILL.md']
  function matches(pattern: string, exactOnly: boolean) {
    const value = pattern
      .replaceAll('\\', '/')
      .replace(/^\.\//, '')
      .replace(/\/$/, '')
    return exactOnly
      ? exact.includes(value)
      : names.some((name) => posix.matchesGlob(name, value))
  }
  if (autoload === false) {
    let enabled = false
    for (const pattern of skills) {
      const prefix = /^[!+-]/.exec(pattern)?.[0] ?? ''
      if (
        matches(pattern.slice(prefix.length), prefix === '+' || prefix === '-')
      )
        enabled = prefix !== '-' && prefix !== '!'
    }
    return enabled
  }
  const plain = skills.filter((p) => !/^[!+-]/.test(p))
  const includes = !plain.length || plain.some((p) => matches(p, false))
  const has = (prefix: string) =>
    skills.some(
      (p) => p.startsWith(prefix) && matches(p.slice(1), prefix !== '!'),
    )
  return ((includes && !has('!')) || has('+')) && !has('-')
}

export function detectSkills(
  files: Tree['files'],
  modes: Tree['modes'],
  manifest: Record<string, unknown>,
  root: string,
  declaration?: unknown,
) {
  const skills: Resource[] = []
  const provided: Resource[] = []
  const filter = (object(manifest.pi) ? manifest.pi.skills : undefined) ?? [
    'skills',
  ]
  if (!Array.isArray(filter))
    throw new Error('Pi 包的 skills 配置必须是路径列表')
  const allow = filter.filter(
    (value) => typeof value === 'string' && !value.startsWith('!'),
  )
  const deny = filter
    .filter((value) => typeof value === 'string' && value.startsWith('!'))
    .map((value) => value.slice(1))
  for (const path of Object.keys(files)) {
    if (
      !(path === 'SKILL.md' || path.endsWith('/SKILL.md')) ||
      !allow.some((pattern) => includesSkill(path, pattern)) ||
      deny.some((pattern) => includesSkill(path, pattern))
    )
      continue
    const directory = posix.dirname(path)
    const prefix = directory === '.' ? '' : `${directory}/`
    const contents = Object.fromEntries(
      Object.entries(files)
        .filter(([file]) => file.startsWith(prefix))
        .map(([file, data]) => [file.slice(prefix.length), data]),
    )
    const permissions = Object.fromEntries(
      Object.entries(modes ?? {})
        .filter(([file]) => file.startsWith(prefix))
        .map(([file, mode]) => [file.slice(prefix.length), mode]),
    )
    const name =
      directory === '.'
        ? (typeof manifest.name === 'string' ? manifest.name : 'skill')
            .replace(/^@/u, '')
            .replaceAll('/', '--')
        : posix.basename(directory)
    const components = discoverResources(
      contents,
      permissions,
      name,
      'skill',
    ).map(({ sourcePath, ...skill }) => skill)
    skills.push(...components)
    if (registrationLoads(path, root, declaration)) provided.push(...components)
  }
  return { skills, provided }
}
