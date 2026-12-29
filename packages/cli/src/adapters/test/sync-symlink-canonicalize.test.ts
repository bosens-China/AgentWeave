import {
  lstat,
  mkdir,
  readFile,
  readlink,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { installFixtureAgents } from '../../test/installed-fixture.js'
import { applyFileOperations, pathState } from '../files.js'
import { applySync, previewSync } from '../index.js'
import type { SyncOptions } from '../types.js'
import { bytes, home, sync } from './sync-fixture.js'

const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'

describe('A1: sync symlink canonicalization', () => {
  it('replaces a same-content symlink in ~/.agents/skills with a real directory, leaves external target untouched, and is unchanged on re-sync', async () => {
    await installFixtureAgents(home, 'codex', 'cursor')
    const skillText =
      '---\nname: shared-skill\ndescription: Shared skill\n---\nFollow these steps.\n'
    const externalDir = join(home, 'skillshare-store/shared-skill')
    await mkdir(externalDir, { recursive: true })
    await writeFile(join(externalDir, 'SKILL.md'), skillText)
    await writeFile(join(externalDir, 'notes.txt'), 'external-sentinel')

    const sharedSkillsRoot = join(home, '.agents/skills')
    await mkdir(sharedSkillsRoot, { recursive: true })
    const linkPath = join(sharedSkillsRoot, 'shared-skill')
    await symlink(externalDir, linkPath, dirLinkType)
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)

    const skill = {
      kind: 'skill' as const,
      id: 'shared-skill',
      name: 'shared-skill',
      files: {
        'SKILL.md': bytes(skillText),
        'notes.txt': bytes('external-sentinel'),
      },
    }
    const opts: SyncOptions = {
      home,
      targetId: 'codex',
      kinds: ['skill'],
      resources: [skill],
    }

    // Preview must flag the symlink as overwrite even though content matches
    const preview = await previewSync(opts)
    expect(preview.changes).toContainEqual(
      expect.objectContaining({
        action: 'overwrite',
        kind: 'skill',
        key: 'skill:shared-skill',
        path: linkPath,
      }),
    )

    // Apply replaces the symlink with a real directory copy
    await applySync({ ...opts, revision: preview.revision })
    const afterInfo = await lstat(linkPath)
    expect(afterInfo.isSymbolicLink()).toBe(false)
    expect(afterInfo.isDirectory()).toBe(true)
    expect(await readFile(join(linkPath, 'SKILL.md'), 'utf8')).toBe(skillText)
    expect(await readFile(join(linkPath, 'notes.txt'), 'utf8')).toBe(
      'external-sentinel',
    )

    // External symlink target MUST remain completely untouched
    expect((await lstat(externalDir)).isDirectory()).toBe(true)
    expect(await readFile(join(externalDir, 'SKILL.md'), 'utf8')).toBe(
      skillText,
    )
    expect(await readFile(join(externalDir, 'notes.txt'), 'utf8')).toBe(
      'external-sentinel',
    )

    // Re-running sync afterwards is unchanged
    const secondPreview = await previewSync(opts)
    expect(secondPreview.changes).toEqual([])
  })

  it('replaces a same-content symlink in a platform private skill directory without touching its external target', async () => {
    await installFixtureAgents(home, 'claude', 'codex', 'cursor')
    const skillText =
      '---\nname: priv-skill\ndescription: Private skill\n---\nPrivate content.\n'
    const externalClaudeDir = join(home, 'legacy-links/claude-priv-skill')
    await mkdir(externalClaudeDir, { recursive: true })
    await writeFile(join(externalClaudeDir, 'SKILL.md'), skillText)

    const claudeSkillsRoot = join(home, '.claude/skills')
    await mkdir(claudeSkillsRoot, { recursive: true })
    const claudeLinkPath = join(claudeSkillsRoot, 'priv-skill')
    await symlink(externalClaudeDir, claudeLinkPath, dirLinkType)

    const skill = {
      kind: 'skill' as const,
      id: 'priv-skill',
      name: 'priv-skill',
      files: { 'SKILL.md': bytes(skillText) },
    }
    const claudeOpts: SyncOptions = {
      home,
      targetId: 'claude',
      kinds: ['skill'],
      resources: [skill],
    }

    const claudePlan = await sync(claudeOpts)
    expect(claudePlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'overwrite',
        kind: 'skill',
        key: 'skill:priv-skill',
        path: claudeLinkPath,
      }),
    )
    expect((await lstat(claudeLinkPath)).isSymbolicLink()).toBe(false)
    expect((await lstat(claudeLinkPath)).isDirectory()).toBe(true)
    expect(await readFile(join(claudeLinkPath, 'SKILL.md'), 'utf8')).toBe(
      skillText,
    )
    // External target remains untouched
    expect(await readFile(join(externalClaudeDir, 'SKILL.md'), 'utf8')).toBe(
      skillText,
    )
    expect((await previewSync(claudeOpts)).changes).toEqual([])

    // Also verify policy-split private skill directory (~/.codex/skills/<id>)
    const externalSplitDir = join(home, 'legacy-links/codex-split-skill')
    await mkdir(externalSplitDir, { recursive: true })
    await writeFile(join(externalSplitDir, 'SKILL.md'), skillText)
    const codexPrivateRoot = join(home, '.codex/skills')
    await mkdir(codexPrivateRoot, { recursive: true })
    const codexLinkPath = join(codexPrivateRoot, 'priv-skill')
    await symlink(externalSplitDir, codexLinkPath, dirLinkType)

    const splitOpts: SyncOptions = {
      home,
      targetId: 'codex',
      kinds: ['skill'],
      resources: [skill],
      syncPolicy: {
        version: 1,
        targets: { cursor: { exclude: ['skill:priv-skill'] } },
        resources: {},
      },
    }
    const splitPlan = await sync(splitOpts)
    expect(splitPlan.changes).toContainEqual(
      expect.objectContaining({
        action: 'overwrite',
        kind: 'skill',
        key: 'skill:priv-skill',
        path: codexLinkPath,
      }),
    )
    expect((await lstat(codexLinkPath)).isSymbolicLink()).toBe(false)
    expect((await lstat(codexLinkPath)).isDirectory()).toBe(true)
    expect(await readFile(join(externalSplitDir, 'SKILL.md'), 'utf8')).toBe(
      skillText,
    )
    expect((await previewSync(splitOpts)).changes).toEqual([])
  })

  it('replaces a different-content symlink without modifying the external target', async () => {
    await installFixtureAgents(home, 'claude')
    const externalDir = join(home, 'external-old-skill')
    await mkdir(externalDir, { recursive: true })
    const oldText = '---\nname: evolve\ndescription: Old\n---\nOld version.\n'
    const newText = '---\nname: evolve\ndescription: New\n---\nNew version.\n'
    await writeFile(join(externalDir, 'SKILL.md'), oldText)
    await writeFile(join(externalDir, 'keep-me.txt'), 'must-not-be-deleted')

    const claudeSkills = join(home, '.claude/skills')
    await mkdir(claudeSkills, { recursive: true })
    const linkPath = join(claudeSkills, 'evolve')
    await symlink(externalDir, linkPath, dirLinkType)

    const opts: SyncOptions = {
      home,
      targetId: 'claude',
      kinds: ['skill'],
      resources: [
        {
          kind: 'skill',
          id: 'evolve',
          name: 'evolve',
          files: { 'SKILL.md': bytes(newText) },
        },
      ],
    }
    await sync(opts)
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(false)
    expect(await readFile(join(linkPath, 'SKILL.md'), 'utf8')).toBe(newText)
    // External target still has its exact original files!
    expect(await readFile(join(externalDir, 'SKILL.md'), 'utf8')).toBe(oldText)
    expect(await readFile(join(externalDir, 'keep-me.txt'), 'utf8')).toBe(
      'must-not-be-deleted',
    )
    expect((await previewSync(opts)).changes).toEqual([])
  })

  it('restores the original symlink on rollback if a later operation fails, without touching the external target', async () => {
    const externalDir = join(home, 'rollback-ext')
    await mkdir(externalDir, { recursive: true })
    await writeFile(join(externalDir, 'SKILL.md'), 'Original')

    const skillsDir = join(home, '.claude/skills')
    await mkdir(skillsDir, { recursive: true })
    const linkPath = join(skillsDir, 'demo')
    await symlink(externalDir, linkPath, dirLinkType)
    const linkExpected = await pathState(linkPath)

    // Create a second target that will change mid-flight (stale expected) to trigger rollback
    const secondPath = join(home, '.claude/other.txt')
    await writeFile(secondPath, 'before')
    const wrongExpected = '0:0:0:0:0:0'

    await expect(
      applyFileOperations(home, [
        {
          path: linkPath,
          expected: linkExpected,
          files: { 'SKILL.md': bytes('Updated') },
        },
        {
          path: secondPath,
          expected: wrongExpected,
          text: 'after',
        },
      ]),
    ).rejects.toThrow(/同步目标已变化/)

    // Symlink is still intact and points to externalDir; externalDir is untouched
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    expect(await readlink(linkPath)).toContain('rollback-ext')
    expect(await readFile(join(externalDir, 'SKILL.md'), 'utf8')).toBe(
      'Original',
    )
  })
})
