import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  assertParents,
  fingerprint,
  object,
  optional,
  pathState,
} from '../../files.js'
import type { FileOperation } from '../../types.js'

export type SharedSkillRecord = {
  usedBy: string[]
  parents?: Record<string, string[]>
}

export async function openSharedSkillsLedger(home: string) {
  const path = join(home, '.agentweave', 'distribution', 'shared-skills.json')
  await assertParents(home, path)
  const expected = await pathState(path)
  const raw = await optional((p) => readFile(p, 'utf8'), path)
  const parsed: unknown = raw ? JSON.parse(raw) : {}
  const records = new Map<string, SharedSkillRecord>()
  if (object(parsed)) {
    for (const [id, value] of Object.entries(parsed)) {
      if (!object(value) || !Array.isArray(value.usedBy)) continue
      const usedBy = value.usedBy.filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      const parents = object(value.parents)
        ? Object.fromEntries(
            Object.entries(value.parents)
              .filter(([, list]) => Array.isArray(list))
              .map(([target, list]) => [
                target,
                (list as unknown[]).filter(
                  (item): item is string => typeof item === 'string',
                ),
              ]),
          )
        : undefined
      if (usedBy.length) {
        records.set(id.toLowerCase(), {
          usedBy: [...new Set(usedBy)].sort(),
          ...(parents && Object.keys(parents).length && { parents }),
        })
      }
    }
  }
  const original = fingerprint(Object.fromEntries(records))

  return {
    records,
    usersOf(skillId: string): string[] {
      return records.get(skillId.toLowerCase())?.usedBy ?? []
    },
    markUsed(skillId: string, targetId: string, parents?: string[]) {
      const key = skillId.toLowerCase()
      const current = records.get(key)
      const usedBy = [...new Set([...(current?.usedBy ?? []), targetId])].sort()
      const nextParents = { ...(current?.parents ?? {}) }
      if (parents?.length) nextParents[targetId] = [...new Set(parents)].sort()
      else delete nextParents[targetId]
      records.set(key, {
        usedBy,
        ...(Object.keys(nextParents).length && { parents: nextParents }),
      })
    },
    release(
      skillId: string,
      targetId: string,
      activeTargetIds?: Set<string>,
    ): { tracked: boolean; stillUsedBy: string[] } {
      const key = skillId.toLowerCase()
      const current = records.get(key)
      if (!current) return { tracked: false, stillUsedBy: [] }
      const remaining = current.usedBy.filter(
        (id) =>
          id !== targetId && (!activeTargetIds || activeTargetIds.has(id)),
      )
      const nextParents = { ...(current.parents ?? {}) }
      delete nextParents[targetId]
      if (!remaining.length) {
        records.delete(key)
      } else {
        records.set(key, {
          usedBy: remaining,
          ...(Object.keys(nextParents).length && { parents: nextParents }),
        })
      }
      return { tracked: true, stillUsedBy: remaining }
    },
    drop(skillId: string) {
      records.delete(skillId.toLowerCase())
    },
    operation(): FileOperation | undefined {
      const data = Object.fromEntries(
        [...records.entries()].sort(([a], [b]) => a.localeCompare(b)),
      )
      if (fingerprint(data) === original) return
      return {
        path,
        expected,
        text: JSON.stringify(data, null, 2) + '\n',
        mode: 0o600,
      }
    },
  }
}

export type SharedSkillsLedger = Awaited<
  ReturnType<typeof openSharedSkillsLedger>
>
