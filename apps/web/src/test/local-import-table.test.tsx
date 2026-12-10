import { describe, expect, test } from 'vitest'
import type { ComparedCandidate, Scan } from '@agentweave/protocol'
import {
  buildFlatImportRows,
  candidateLabels,
  countImportKinds,
  defaultLocalTableSelections,
  isRowCheckboxDisabled,
  mergeCandidates,
  mergedTableSelections,
  toggleMergedRowSelection,
} from '../features/import/selection/import-selection'
import { describeRepositoryConflict } from '../features/import/repository-conflict'

function skillCandidate(
  id: string,
  name: string,
  contentHash: string,
  extra: Partial<ComparedCandidate> = {},
): ComparedCandidate {
  return {
    id,
    targetId: extra.targetId ?? 'codex',
    status: extra.status ?? 'new',
    contentHash,
    resource: {
      kind: 'skill',
      id: name,
      name,
      files: { 'SKILL.md': 'IyBza2lsbA==' },
    },
    ...extra,
  }
}

const targets: Scan['targets'] = [
  { id: 'codex', name: 'Codex' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'antigravity', name: 'Antigravity' },
]

describe('本机发现表格合并与默认勾选', () => {
  test('相同内容的资源合并为一行，并对平台取并集（如 {a, b} ∪ {b} = {a, b}）', () => {
    const candidates: ComparedCandidate[] = [
      skillCandidate('c1', 'alpha', 'hash-same', {
        targetId: 'codex',
        readers: ['codex', 'cursor'],
        physicalPath: '~/.agents/skills/alpha',
      }),
      skillCandidate('c2', 'alpha', 'hash-same', {
        targetId: 'cursor',
        readers: ['cursor'],
        physicalPath: '~/.cursor/skills/alpha',
      }),
      skillCandidate('c3', 'beta', 'hash-beta', {
        targetId: 'codex',
        readers: ['codex', 'cursor'],
        physicalPath: '~/.agents/skills/beta',
      }),
      skillCandidate('c4', 'beta', 'hash-beta', {
        targetId: 'antigravity',
        readers: ['antigravity'],
        physicalPath: '~/.gemini/config/skills/beta',
      }),
    ]

    const rows = mergeCandidates(candidates, targets)
    expect(rows).toHaveLength(2)

    const alpha = rows.find((r) => r.item.resource.name === 'alpha')!
    expect(alpha.platforms).toEqual(['codex', 'cursor'])
    expect(alpha.memberIds).toEqual(['c1', 'c2'])
    expect(alpha.paths).toEqual([
      '~/.agents/skills/alpha',
      '~/.cursor/skills/alpha',
    ])

    const beta = rows.find((r) => r.item.resource.name === 'beta')!
    expect(beta.platforms).toEqual(['codex', 'cursor', 'antigravity'])
    expect(beta.memberIds).toEqual(['c3', 'c4'])
  })

  test('普通可导入项默认勾选，特殊状态默认不勾选', () => {
    const candidates: ComparedCandidate[] = [
      // 普通项（两份同内容副本）-> 默认勾选 1 份
      skillCandidate('normal-1', 'clean-skill', 'h-clean', {
        targetId: 'codex',
        readers: ['codex', 'cursor'],
      }),
      skillCandidate('normal-2', 'clean-skill', 'h-clean', {
        targetId: 'cursor',
        readers: ['cursor'],
      }),
      // 已在仓库 -> 不勾选
      skillCandidate('same-1', 'in-repo', 'h-same', {
        status: 'same',
        targetId: 'codex',
      }),
      // 与仓库有差异 -> 不勾选
      skillCandidate('repo-conflict', 'diff-repo', 'h-diff', {
        status: 'conflict',
        conflictWithRepository: true,
        targetId: 'codex',
      }),
      // 跨平台多版本冲突 -> 两个版本都不默认勾选
      skillCandidate('multi-v1', 'multi-skill', 'h-v1', {
        status: 'conflict',
        targetId: 'codex',
      }),
      skillCandidate('multi-v2', 'multi-skill', 'h-v2', {
        status: 'conflict',
        targetId: 'cursor',
      }),
      // 内置资源 -> 不勾选
      skillCandidate('builtin-1', 'sys-skill', 'h-sys', {
        builtin: true,
        targetId: 'codex',
      }),
      // 插件内包含 -> 不勾选
      skillCandidate('bundled-1', 'plugin-skill', 'h-bundled', {
        bundledBy: ['my-plugin'],
        targetId: 'codex',
      }),
      // 多候选 -> 不勾选
      skillCandidate('alt-1', 'alt-skill', 'h-alt', {
        componentAlternatives: ['alt-2'],
        targetId: 'codex',
      }),
    ]

    const chosen = defaultLocalTableSelections(candidates)
    expect(chosen).toEqual([{ id: 'normal-1' }])

    // 多版本冲突在未勾选时，两行都应标记 conflict=true
    const labelV1 = candidateLabels(candidates[4], candidates, chosen)
    const labelV2 = candidateLabels(candidates[5], candidates, chosen)
    expect(labelV1.conflict).toBe(true)
    expect(labelV2.conflict).toBe(true)
  })

  test('合并行勾选/取消勾选、多版本互斥和表头全选逻辑正确', () => {
    const candidates: ComparedCandidate[] = [
      skillCandidate('a1', 'shared', 'h1', {
        targetId: 'codex',
        readers: ['codex', 'cursor'],
      }),
      skillCandidate('a2', 'shared', 'h1', {
        targetId: 'cursor',
        readers: ['cursor'],
      }),
      skillCandidate('m1', 'clash', 'hv1', {
        status: 'conflict',
        targetId: 'codex',
      }),
      skillCandidate('m2', 'clash', 'hv2', {
        status: 'conflict',
        targetId: 'cursor',
      }),
      skillCandidate('b1', 'builtin-item', 'hb', {
        builtin: true,
        targetId: 'codex',
      }),
    ]

    const initial = defaultLocalTableSelections(candidates)
    expect(initial).toEqual([{ id: 'a1' }])

    const rows = mergeCandidates(candidates, targets, initial)
    const sharedRow = rows.find((r) => r.item.resource.name === 'shared')!
    const clashV1 = rows.find((r) => r.item.id === 'm1')!
    const clashV2 = rows.find((r) => r.item.id === 'm2')!

    // 表头全选此时处于完全勾选态（跳过冲突项与内置项）
    const bulkInitial = mergedTableSelections(rows, candidates, initial)
    expect(bulkInitial.complete).toBe(true)
    expect(bulkInitial.selected).toBe(1)
    expect(bulkInitial.next).toEqual([])

    // 取消勾选合并行会清掉该行全部成员
    const unchecked = toggleMergedRowSelection(
      sharedRow,
      candidates,
      [{ id: 'a1' }, { id: 'a2' }],
      false,
    )
    expect(unchecked).toEqual([])

    // 冲突多版本互斥选择
    const pickV1 = toggleMergedRowSelection(clashV1, candidates, initial, true)
    expect(pickV1).toEqual([{ id: 'a1' }, { id: 'm1' }])
    const pickV2 = toggleMergedRowSelection(clashV2, candidates, pickV1, true)
    expect(pickV2).toEqual([{ id: 'a1' }, { id: 'm2' }])
  })

  test('支持按平台名搜索且 Tab 计数与合并后行数一致', () => {
    const scan: Scan = {
      targets,
      candidates: [
        skillCandidate('s1', 'shared-skill', 'h-shared', {
          targetId: 'codex',
          readers: ['codex', 'cursor'],
        }),
        skillCandidate('s2', 'shared-skill', 'h-shared', {
          targetId: 'cursor',
          readers: ['cursor'],
        }),
        skillCandidate('s3', 'anti-only', 'h-anti', {
          targetId: 'antigravity',
          readers: ['antigravity'],
        }),
        skillCandidate('s4', 'builtin-only', 'h-builtin', {
          targetId: 'codex',
          builtin: true,
        }),
      ],
      warnings: [],
      issues: [
        {
          id: 'issue-builtin',
          targetId: 'codex',
          kind: 'skill',
          name: 'builtin-bad',
          warning: 'bad',
          reason: 'bad',
          editable: false,
          builtin: true,
        },
      ],
      localChanges: { removed: [] },
    }

    expect(countImportKinds(scan).get('skill')).toBe(2)

    const allRows = buildFlatImportRows({
      scan,
      kind: 'skill',
      filter: 'all',
      query: '',
      chosen: [],
    })
    expect(allRows.rows).toHaveLength(2)

    const byPlatform = buildFlatImportRows({
      scan,
      kind: 'skill',
      filter: 'all',
      query: 'Antigravity',
      chosen: [],
    })
    expect(byPlatform.rows).toHaveLength(1)
    expect(byPlatform.rows[0].type).toBe('candidate')
    if (byPlatform.rows[0].type === 'candidate') {
      expect(byPlatform.rows[0].item.resource.name).toBe('anti-only')
      expect(byPlatform.rows[0].platforms).toEqual(['antigravity'])
    }
  })

  test('同名不同版本组装为树形父子行（children），智能对比版本号并允许子行互斥单选', () => {
    const scan: Scan = {
      targets,
      candidates: [
        skillCandidate('v-old', 'demo-skill', 'h-old', {
          targetId: 'cursor',
          readers: ['cursor'],
          version: '1.0.0',
          status: 'conflict',
        }),
        skillCandidate('v-new', 'demo-skill', 'h-new', {
          targetId: 'codex',
          readers: ['codex', 'antigravity'],
          version: '1.2.0',
          status: 'conflict',
        }),
      ],
      warnings: [],
      issues: [],
      localChanges: { removed: [] },
    }

    expect(countImportKinds(scan).get('skill')).toBe(1)
    const { rows } = buildFlatImportRows({
      scan,
      kind: 'skill',
      filter: 'importable',
      query: '',
      chosen: [],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].type).toBe('conflict-group')
    if (rows[0].type === 'conflict-group') {
      expect(rows[0].platforms).toEqual(['codex', 'cursor', 'antigravity'])
      expect(rows[0].smartHint).toContain('v1.2.0 > v1.0.0')
      expect(rows[0].children).toHaveLength(2)
      expect(rows[0].children[0].item.id).toBe('v-new')
      expect(rows[0].children[0].versionHint).toBe('newer')
      expect(rows[0].children[1].item.id).toBe('v-old')
      expect(rows[0].children[1].versionHint).toBe('older')

      const pickNew = toggleMergedRowSelection(
        rows[0].children[0],
        scan.candidates,
        [],
        true,
      )
      expect(pickNew).toEqual([{ id: 'v-new' }])
      const pickOld = toggleMergedRowSelection(
        rows[0].children[1],
        scan.candidates,
        pickNew,
        true,
      )
      expect(pickOld).toEqual([{ id: 'v-old' }])
    }
  })

  test('与仓库有差异的冲突项禁止在表格直接勾选，并生成智能版本对比提示', () => {
    const repoConflict = skillCandidate('diff-1', 'my-skill', 'h-local', {
      status: 'conflict',
      conflictWithRepository: true,
      version: '1.0.0',
      repositoryComparison: {
        version: '1.3.0',
        versionRelation: 'repo-newer',
      },
    })
    expect(isRowCheckboxDisabled(repoConflict)).toBe(true)

    const [row] = mergeCandidates([repoConflict], targets)
    expect(toggleMergedRowSelection(row, [repoConflict], [], true)).toEqual([])

    const info = describeRepositoryConflict(repoConflict)
    expect(info.badge?.label).toBe('仓库较新 (v1.3.0 > v1.0.0)')
    expect(info.detail).toContain('不建议用本地旧版覆盖仓库')
  })

  test('仅 hooks 等非核心扩展差异的插件允许直接勾选导入，并给出清晰提示', () => {
    const hooksOnlyPlugin: ComparedCandidate = {
      id: 'plugin-hooks-1',
      targetId: 'codex',
      physicalPath: '/codex/plugins/kit',
      status: 'conflict',
      conflictWithRepository: true,
      contentHash: 'h-hooks',
      version: '1.0.0',
      repositoryComparison: {
        version: '1.0.0',
        versionRelation: 'same',
        pluginDifference: {
          nonCoreOnly: true,
          areas: ['hooks'],
        },
      },
      resource: {
        kind: 'plugin',
        id: 'kit',
        name: 'kit',
        format: 'codex',
        unsupported: ['hooks'],
        files: { 'hooks/hooks.json': 'e30=' },
      },
    }
    expect(isRowCheckboxDisabled(hooksOnlyPlugin)).toBe(false)

    const [row] = mergeCandidates([hooksOnlyPlugin], targets)
    expect(toggleMergedRowSelection(row, [hooksOnlyPlugin], [], true)).toEqual([
      { id: 'plugin-hooks-1', replace: true },
    ])

    const info = describeRepositoryConflict(hooksOnlyPlugin)
    expect(info.nonCoreOnly).toBe(true)
    expect(info.badge?.label).toBe('仅 hooks 差异')
    expect(info.detail).toContain('允许直接导入覆盖中央仓库')
  })
})
