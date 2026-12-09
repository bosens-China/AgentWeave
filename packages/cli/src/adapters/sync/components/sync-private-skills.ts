import type { Resource } from '@agentweave/protocol'
import { join } from 'node:path'
import { actualPath, fingerprint, keyOf } from '../../files.js'
import { readSkills } from '../../skills.js'
import type { NativeTarget, SectionPlan } from '../../types.js'

export async function planPrivateSkillDuplicates({
  target,
  snapshot,
  desired,
  selective,
  cleanDuplicates,
  section,
  warnings,
}: {
  target: NativeTarget
  snapshot: Awaited<ReturnType<typeof readSkills>>
  desired: Map<string, Resource>
  selective: boolean
  cleanDuplicates: boolean
  section: SectionPlan
  warnings: string[]
}): Promise<void> {
  if (target.privateSkills) {
    const privateSnapshot = await readSkills(target.privateSkills, target)
    warnings.push(...privateSnapshot.warnings)
    const sharedSkillIds = new Set(
      [...desired.keys()].map((id) => id.toLowerCase()),
    )
    const sharedLocations = new Set<string>()
    for (const entry of snapshot.entries) {
      const id = entry.resource.id.toLowerCase()
      if (!selective) sharedSkillIds.add(id)
      if (sharedSkillIds.has(id))
        sharedLocations.add(await actualPath(entry.path))
    }
    for (const dup of privateSnapshot.entries) {
      if (!sharedSkillIds.has(dup.resource.id.toLowerCase())) continue
      const sharedPath = join(target.skills, dup.resource.id)
      const privatePath = await actualPath(dup.path)
      if (
        sharedLocations.has(privatePath) ||
        privatePath === (await actualPath(sharedPath))
      )
        continue
      if (cleanDuplicates) {
        section.changes.push({
          action: 'delete',
          key: keyOf(dup.resource),
          name: dup.resource.name,
          kind: 'skill',
          beforeHash: dup.physicalHash,
          path: dup.path,
        })
        section.operations.push({
          path: dup.path,
          expected: dup.expected,
          beforeFingerprint: fingerprint({
            files: dup.resource.files,
            modes: dup.resource.modes ?? {},
          }),
          verifyTree: !dup.flat,
        })
      } else {
        warnings.push(
          `${target.name} 的私有目录 ${dup.path} 与共享目录 ${sharedPath} 存在同名 Skill「${dup.resource.name}」，可勾选清理重复副本`,
        )
      }
    }
  }
}
