import {
  DEFAULT_INSTRUCTION_BLOCK_ID,
  findManagedBlockIds,
  formatManagedBlock,
  stripPluginManagedBlocks,
  type Resource,
} from '@agentweave/protocol'
import { utf8Text } from '../../central/validation.js'
import type { NativeTarget, ResourceEntry, SectionPlan } from '../types.js'
import { readFile } from 'node:fs/promises'
import { fingerprint, keyOf, optional, pathState } from '../files.js'
import {
  extractManagedBlock,
  instructionsMatch,
  normalizeInstructionText,
  removeManagedBlock,
  upsertManagedBlock,
} from './instruction-block.js'

const MDC_FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)*/
const DEFAULT_MDC_FRONTMATTER = [
  '---',
  'description: AgentWeave 全局规则',
  'alwaysApply: true',
  '---',
  '',
  '',
].join('\n')

function isMdcPath(path: string): boolean {
  return path.toLowerCase().endsWith('.mdc')
}

export function isInstructionFileEmpty(path: string, text: string): boolean {
  if (!text.trim()) return true
  if (!isMdcPath(path)) return false
  const { frontmatter, body } = splitMdcFrontmatter(text)
  return (
    instructionsMatch(frontmatter.trimEnd(), DEFAULT_MDC_FRONTMATTER.trimEnd()) &&
    !body.trim()
  )
}

function splitMdcFrontmatter(rawText: string): {
  frontmatter: string
  body: string
} {
  const match = rawText.match(MDC_FRONTMATTER_RE)
  if (!match) return { frontmatter: '', body: rawText }
  return { frontmatter: match[0], body: rawText.slice(match[0].length) }
}

function wrapUnmanagedBody(
  rawBody: string,
  desiredContent: string,
  blockId = DEFAULT_INSTRUCTION_BLOCK_ID,
): ReturnType<typeof upsertManagedBlock> {
  if (
    blockId === DEFAULT_INSTRUCTION_BLOCK_ID &&
    instructionsMatch(rawBody, desiredContent)
  ) {
    return upsertManagedBlock(rawBody, desiredContent, blockId)
  }
  if (blockId === DEFAULT_INSTRUCTION_BLOCK_ID) {
    const pluginIds = findManagedBlockIds(rawBody)
    if (pluginIds.length) {
      const stripped = stripPluginManagedBlocks(rawBody)
      if (instructionsMatch(stripped.trim(), desiredContent.trim())) {
        try {
          const eol = rawBody.match(/\r?\n/)?.[0] ?? '\n'
          const blocks: Array<{ start: number; end: number; raw: string }> = []
          for (const id of pluginIds) {
            const match = extractManagedBlock(rawBody, id)
            if (match.found) {
              blocks.push({
                start: match.startIndex,
                end: match.endIndex,
                raw: rawBody.slice(match.startIndex, match.endIndex),
              })
            }
          }
          blocks.sort((a, b) => a.start - b.start)
          const textBeforeFirst = blocks.length
            ? rawBody.slice(0, blocks[0].start).trim()
            : ''
          const wrappedPersonal = formatManagedBlock(
            desiredContent,
            blockId,
          ).replaceAll('\n', eol)
          const parts = textBeforeFirst
            ? [wrappedPersonal, ...blocks.map((b) => b.raw)]
            : [...blocks.map((b) => b.raw), wrappedPersonal]
          return { text: parts.join(eol + eol) + eol, mode: 'wrap' }
        } catch {
          // Fall back to standard append when a plugin block marker is malformed.
        }
      }
    } else if (instructionsMatch(rawBody.trim(), desiredContent.trim())) {
      const eol = rawBody.match(/\r?\n/)?.[0] ?? '\n'
      const wrappedPersonal = formatManagedBlock(
        desiredContent,
        blockId,
      ).replaceAll('\n', eol)
      return { text: wrappedPersonal + eol, mode: 'wrap' }
    }
  }
  return upsertManagedBlock(rawBody, desiredContent, blockId)
}

export type InstructionEntry = ResourceEntry & {
  rawText: string
  managed: boolean
}

export async function readInstructions(target: NativeTarget) {
  if (!target.instructionsPaths)
    throw new Error(`${target.name} 不支持全局指令`)
  const blockId = target.instructionsBlockId
  const entries: InstructionEntry[] = []
  for (const path of target.instructionsPaths) {
    const bytes = await optional((file) => readFile(file), path)
    if (bytes === null) continue
    let rawText: string
    try {
      rawText = utf8Text(bytes)
    } catch (error) {
      throw new Error(`${path} 的全局指令必须是有效的 UTF-8 文本`, {
        cause: error,
      })
    }
    const block = extractManagedBlock(rawText, blockId)
    const managed = block.found
    const rawBody = isMdcPath(path)
      ? splitMdcFrontmatter(rawText).body
      : rawText
    const text = block.found ? block.content : stripPluginManagedBlocks(rawBody)
    entries.push({
      path,
      expected: await pathState(path),
      rawText,
      managed,
      resource: {
        kind: 'instructions',
        id: 'agents',
        name: 'AGENTS.md',
        text,
      },
    })
  }
  const effective =
    target.instructionsPaths.length > 1
      ? (entries.find(({ rawText }) => rawText.trim()) ?? entries[0])
      : entries[0]
  return { entries, effective }
}

export function planInstructions(
  target: NativeTarget,
  { entries, effective }: Awaited<ReturnType<typeof readInstructions>>,
  desired: Map<string, Resource>,
  selective: boolean,
  warnings: string[],
  allowSelectiveDelete = false,
): SectionPlan {
  const defaultPath = target.instructions
  if (!defaultPath) throw new Error(`${target.name} 不支持全局指令`)
  const blockId = target.instructionsBlockId
  const resource = desired.values().next().value
  if (desired.size > 1) {
    const reason = `${target.name} 的全局位置只能使用一份指令文件，请单独选择一份分发`
    warnings.push(reason)
    const skipped = Object.fromEntries(
      [...desired.values()].map((item) => [keyOf(item), reason]),
    )
    return { changes: [], operations: [], skipped }
  }
  if (
    !resource ||
    (typeof resource.text === 'string' && !resource.text.trim())
  ) {
    if (!resource && selective && !allowSelectiveDelete)
      return { changes: [], operations: [] }
    const managedEntries = entries.filter((entry) => entry.managed)
    if (!managedEntries.length) return { changes: [], operations: [] }
    const changes: SectionPlan['changes'] = []
    const operations: SectionPlan['operations'] = []
    for (const entry of managedEntries) {
      const removed = removeManagedBlock(entry.rawText, blockId)
      if (!removed.found) continue
      const empty = removed.empty || isInstructionFileEmpty(entry.path, removed.text)
      changes.push({
        beforeHash: fingerprint(
          normalizeInstructionText(entry.resource.text ?? ''),
        ),
        ...(empty ? {} : { afterHash: fingerprint(removed.text) }),
        action: empty ? 'delete' : 'overwrite',
        ...(!empty && { detail: 'update-block' as const }),
        path: entry.path,
        key: keyOf(resource ?? entry.resource),
        name: (resource ?? entry.resource).name,
        kind: 'instructions',
      })
      operations.push({
        path: entry.path,
        expected: entry.expected,
        ...(empty ? {} : { text: removed.text }),
        beforeFingerprint: fingerprint(entry.rawText),
      })
    }
    return { changes, operations }
  }
  if (typeof resource.text !== 'string') throw new Error('指令资源缺少正文')
  if (target.id !== 'claude' && /^(?:@|!\[)[^\s]/m.test(resource.text)) {
    warnings.push(
      `${resource.name} 含有文件引用，请确认 ${target.name} 能读取这些引用`,
    )
  }
  const path = effective?.path ?? defaultPath
  const current = effective ?? entries.find((entry) => entry.path === path)
  const targetBody = normalizeInstructionText(resource.text)
  if (
    current?.managed &&
    instructionsMatch(current.resource.text ?? '', resource.text)
  ) {
    return {
      changes: [],
      operations: [],
      aligned: [
        {
          id: resource.id,
          path,
          local: fingerprint(
            normalizeInstructionText(current.resource.text ?? ''),
          ),
        },
      ],
    }
  }
  let upserted: ReturnType<typeof upsertManagedBlock>
  if (isMdcPath(path)) {
    if (!current) {
      const base = upsertManagedBlock(null, resource.text, blockId)
      upserted = {
        ...base,
        text: `${DEFAULT_MDC_FRONTMATTER}${base.text}`,
      }
    } else if (current.managed) {
      upserted = upsertManagedBlock(current.rawText, resource.text, blockId)
    } else {
      const { frontmatter, body } = splitMdcFrontmatter(current.rawText)
      const base = body.trim()
        ? wrapUnmanagedBody(body, resource.text, blockId)
        : upsertManagedBlock(null, resource.text, blockId)
      upserted = {
        ...base,
        text: `${frontmatter || DEFAULT_MDC_FRONTMATTER}${base.text}`,
      }
    }
  } else if (current && !current.managed) {
    upserted = wrapUnmanagedBody(current.rawText, resource.text, blockId)
  } else {
    upserted = upsertManagedBlock(
      current?.rawText ?? null,
      resource.text,
      blockId,
    )
  }
  if (
    target.instructionsLimit &&
    [...upserted.text].length > target.instructionsLimit
  ) {
    const reason = `${target.name} 的全局指令最多读取 ${target.instructionsLimit} 字符，当前写入后将超出上限`
    warnings.push(reason)
    return {
      changes: [],
      operations: [],
      skipped: { [keyOf(resource)]: reason },
    }
  }
  const action = current ? 'overwrite' : 'add'
  const changes: SectionPlan['changes'] = [
    {
      ...(current?.managed && {
        beforeHash: fingerprint(
          normalizeInstructionText(current.resource.text ?? ''),
        ),
      }),
      afterHash: fingerprint(targetBody),
      action,
      ...(current && { detail: 'update-block' as const }),
      path,
      key: keyOf(resource),
      name: resource.name,
      kind: 'instructions',
    },
  ]
  return {
    changes,
    operations: [
      {
        path,
        expected: current?.expected ?? null,
        text: upserted.text,
        beforeFingerprint: fingerprint(current?.rawText),
      },
    ],
  }
}
