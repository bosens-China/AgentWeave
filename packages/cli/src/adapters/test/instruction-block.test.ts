import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  planInstructions,
  readInstructions,
} from '../instructions/instructions.js'
import { resolveTargets, targetFor } from '../targets.js'
import {
  extractManagedBlock,
  INSTRUCTION_BLOCK_END,
  INSTRUCTION_BLOCK_START,
  removeManagedBlock,
  upsertManagedBlock,
} from '../instructions/instruction-block.js'

it('creates a fenced block for new or empty files', () => {
  expect(upsertManagedBlock(null, 'Line 1\nLine 2\n')).toEqual({
    mode: 'create',
    text: `${INSTRUCTION_BLOCK_START}\nLine 1\nLine 2\n${INSTRUCTION_BLOCK_END}\n`,
  })
  expect(upsertManagedBlock('   \n', 'Hello')).toEqual({
    mode: 'create',
    text: `${INSTRUCTION_BLOCK_START}\nHello\n${INSTRUCTION_BLOCK_END}\n`,
  })
})

it('appends without disturbing third-party blocks and updates strictly in place', () => {
  const existing =
    '<!-- loci:start -->\nLoci rules\n<!-- loci:end -->\n\nPersonal Claude note\n'
  const appended = upsertManagedBlock(existing, 'Shared ELI5 rule')
  expect(appended.mode).toBe('append')
  expect(appended.text).toBe(
    `<!-- loci:start -->\nLoci rules\n<!-- loci:end -->\n\nPersonal Claude note\n${INSTRUCTION_BLOCK_START}\nShared ELI5 rule\n${INSTRUCTION_BLOCK_END}\n`,
  )

  const updated = upsertManagedBlock(appended.text, 'Updated ELI5 rule')
  expect(updated.mode).toBe('update')
  expect(updated.text).toBe(
    `<!-- loci:start -->\nLoci rules\n<!-- loci:end -->\n\nPersonal Claude note\n${INSTRUCTION_BLOCK_START}\nUpdated ELI5 rule\n${INSTRUCTION_BLOCK_END}\n`,
  )
  expect(extractManagedBlock(updated.text)).toMatchObject({
    found: true,
    content: 'Updated ELI5 rule',
  })
})

it('wraps exact matching raw content on first sync instead of duplicating it', () => {
  const wrapped = upsertManagedBlock('Same rule\n', 'Same rule')
  expect(wrapped.mode).toBe('wrap')
  expect(wrapped.text).toBe(
    `${INSTRUCTION_BLOCK_START}\nSame rule\n${INSTRUCTION_BLOCK_END}\n`,
  )
})

it('removes only the managed block and marks empty only when nothing else remains', () => {
  const mixed = `<!-- loci:start -->\nLoci\n<!-- loci:end -->\n\n${INSTRUCTION_BLOCK_START}\nMine\n${INSTRUCTION_BLOCK_END}\n\nTrailing note\n`
  const kept = removeManagedBlock(mixed)
  expect(kept).toEqual({
    found: true,
    empty: false,
    text: '<!-- loci:start -->\nLoci\n<!-- loci:end -->\n\n\nTrailing note\n',
  })

  const onlyManaged = `${INSTRUCTION_BLOCK_START}\nMine\n${INSTRUCTION_BLOCK_END}\n`
  expect(removeManagedBlock(onlyManaged)).toEqual({
    found: true,
    empty: true,
    text: '',
  })
})

it('preserves raw line endings, spacing and Markdown outside the block', () => {
  const prefix = 'Third-party rule  \r\n\r\n'
  const suffix = '\nAnother rule  \n'
  const raw = [
    prefix,
    INSTRUCTION_BLOCK_START,
    '\r\nold\r\n',
    INSTRUCTION_BLOCK_END,
    '\r\n',
    suffix,
  ].join('')
  expect(upsertManagedBlock(raw, 'updated\nrule').text).toBe(
    [
      prefix,
      INSTRUCTION_BLOCK_START,
      '\r\nupdated\r\nrule\r\n',
      INSTRUCTION_BLOCK_END,
      '\r\n',
      suffix,
    ].join(''),
  )
  expect(removeManagedBlock(raw).text).toBe(prefix + suffix)
  expect(upsertManagedBlock(prefix, 'new').text).toBe(
    [
      prefix,
      INSTRUCTION_BLOCK_START,
      '\r\nnew\r\n',
      INSTRUCTION_BLOCK_END,
      '\r\n',
    ].join(''),
  )
})

it('throws instead of clobbering files with malformed or duplicate markers', () => {
  expect(() =>
    extractManagedBlock(`${INSTRUCTION_BLOCK_START}\nMissing end\n`),
  ).toThrow('不完整或重复')
  expect(() =>
    extractManagedBlock(
      `${INSTRUCTION_BLOCK_END}\n${INSTRUCTION_BLOCK_START}\n`,
    ),
  ).toThrow('之前')
  expect(() =>
    extractManagedBlock(
      `${INSTRUCTION_BLOCK_START}\na\n${INSTRUCTION_BLOCK_END}\n${INSTRUCTION_BLOCK_START}\nb\n${INSTRUCTION_BLOCK_END}\n`,
    ),
  ).toThrow('不完整或重复')
})

it.each([INSTRUCTION_BLOCK_START, INSTRUCTION_BLOCK_END])(
  'rejects a reserved body line before writing: %s',
  (marker) => {
    const body = `Example\r\n  ${marker}\t\r\nEnd`
    expect(() => upsertManagedBlock(null, body)).toThrow(
      '正文不能包含保留标记行',
    )
    expect(() => upsertManagedBlock('Personal notes', body)).toThrow(
      '正文不能包含保留标记行',
    )
    expect(
      extractManagedBlock(upsertManagedBlock(null, `inline ${marker}`).text),
    ).toMatchObject({ content: `inline ${marker}` })
  },
)

it('creates, reads, updates, and cleanly deletes Cursor .mdc global rules with alwaysApply frontmatter', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-cursor-mdc-'))
  try {
    const cursor = targetFor(await resolveTargets({ home }), 'cursor')
    expect(cursor.instructions).toBe(join(home, '.cursor/rules/agentweave.mdc'))

    const resource = {
      kind: 'instructions' as const,
      id: 'agents',
      name: 'AGENTS.md',
      text: '默认用 ELI5 的方式说话',
    }
    const desired = new Map([['agents', resource]])

    const initial = planInstructions(
      cursor,
      await readInstructions(cursor),
      desired,
      false,
      [],
    )
    expect(initial.changes).toHaveLength(1)
    expect(initial.changes[0].action).toBe('add')
    const written = initial.operations[0].text!
    expect(written).toContain('alwaysApply: true')
    expect(written).toContain(INSTRUCTION_BLOCK_START)
    expect(written).toContain('默认用 ELI5 的方式说话')

    await mkdir(join(home, '.cursor/rules'), { recursive: true })
    await writeFile(cursor.instructions!, written, 'utf8')

    const readBack = await readInstructions(cursor)
    expect(readBack.effective?.managed).toBe(true)
    expect(readBack.effective?.resource.text).toBe('默认用 ELI5 的方式说话')

    const aligned = planInstructions(cursor, readBack, desired, false, [])
    expect(aligned.changes).toEqual([])
    expect(aligned.aligned).toHaveLength(1)

    const cleared = planInstructions(
      cursor,
      readBack,
      new Map([['agents', { ...resource, text: '' }]]),
      true,
      [],
    )
    expect(cleared.changes).toEqual([
      expect.objectContaining({ action: 'delete', key: 'instructions:agents' }),
    ])

    const removed = planInstructions(cursor, readBack, new Map(), false, [])
    expect(removed.changes).toHaveLength(1)
    expect(removed.changes[0].action).toBe('delete')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
