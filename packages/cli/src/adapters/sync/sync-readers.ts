import { readMcp } from '../mcp/mcp.js'
import { readSkills } from '../skills.js'
import type { NativeTarget } from '../types.js'

export function createSyncReaders(target: NativeTarget) {
  let skills: ReturnType<typeof readSkills> | undefined
  let shared:
    | Promise<Awaited<ReturnType<typeof readSkills>>['entries']>
    | undefined
  let mcp: ReturnType<typeof readMcp> | undefined
  const sharedRead = () =>
    (shared ??= Promise.all(
      target.sharedSkills.map((path) => readSkills(path, target)),
    ).then((groups) => groups.flatMap((s) => s.entries)))
  const skillRead = () => (skills ??= readSkills(target.skills, target))
  const mcpRead = () => (mcp ??= readMcp(target))
  return { sharedRead, skillRead, mcpRead }
}
