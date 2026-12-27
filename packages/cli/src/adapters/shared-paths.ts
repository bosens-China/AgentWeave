import type { Resource } from '@agentweave/protocol'
import { readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { actualPath, optional } from './files.js'
import type { NativeTarget } from './types.js'

export async function isSharedPoolConsumer(
  target: NativeTarget,
  sharedRoot: string,
): Promise<boolean> {
  if (target.usesSharedSkills) return true
  if ((await actualPath(target.skills)) === sharedRoot) return true
  for (const dir of target.sharedSkills) {
    if ((await actualPath(dir)) === sharedRoot) return true
  }
  return false
}

export function sharedConsumers(targets: NativeTarget[], target: NativeTarget) {
  const paths = new Map<string, Promise<string>>()
  const linkedSkills = new Map<string, Promise<Set<string>>>()
  const peers = targets.filter((t) => t.detected && t.id !== target.id)
  function canonical(path: string) {
    if (!paths.has(path)) paths.set(path, actualPath(path))
    return paths.get(path)!
  }
  async function readLinks(root: string) {
    // readSkills follows immediate symlink entries. An alias may have a
    // completely different directory name from the skill it points to.
    const entries = await optional(
      (path) => readdir(path, { withFileTypes: true }),
      root,
    ).catch(() => null)
    return new Set(
      await Promise.all(
        (entries ?? [])
          .filter((e) => e.isSymbolicLink())
          .map((e) => canonical(join(root, e.name))),
      ),
    )
  }
  async function readsSkill(root: string, location: string) {
    const path = await canonical(root)
    if (location === path || location.startsWith(path + sep)) return true
    if (!linkedSkills.has(root)) linkedSkills.set(root, readLinks(root))
    return (await linkedSkills.get(root)!).has(location)
  }
  return async (kind: Resource['kind'], path: string) => {
    if (kind !== 'skill' && kind !== 'instructions') return []
    const location = await canonical(path)
    const readers: string[] = []
    for (const peer of peers) {
      if (kind === 'skill') {
        const roots = [peer.skills, ...peer.sharedSkills]
        if (
          (
            await Promise.all(roots.map((root) => readsSkill(root, location)))
          ).some(Boolean)
        )
          readers.push(peer.name)
      } else if (
        (
          await Promise.all((peer.instructionsPaths ?? []).map(canonical))
        ).includes(location)
      )
        readers.push(peer.name)
    }
    return readers
  }
}
