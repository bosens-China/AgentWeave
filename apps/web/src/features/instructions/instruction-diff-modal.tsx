import { Alert, Modal, Tag } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import type { CleanInstructionFilePreview } from '@agentweave/protocol'

type DiffLine =
  | { type: 'context'; lineNumber: number; text: string }
  | { type: 'remove'; lineNumber: number; text: string }
  | { type: 'ellipsis' }

function shortenHomePath(filePath: string): string {
  return filePath
    .replace(/^\/(?:Users|home)\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
}

function splitLines(text: string): string[] {
  if (!text) return []
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n$/, '')
  return normalized ? normalized.split('\n') : []
}

/**
 * Computes exact removed lines using LCS between `beforeText` and `afterText`,
 * avoiding false matches when a deleted block shares blank or repeated lines
 * with surrounding surviving text.
 */
function buildRemovalDiff(beforeText: string, afterText: string): DiffLine[] {
  const before = splitLines(beforeText)
  const after = splitLines(afterText)
  const n = before.length
  const m = after.length
  const removedMask = new Array<boolean>(n).fill(true)

  // Trim identical prefix & suffix first to keep DP small even on large files.
  let prefix = 0
  while (prefix < n && prefix < m && before[prefix] === after[prefix]) {
    removedMask[prefix] = false
    prefix++
  }
  let suffix = 0
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    before[n - 1 - suffix] === after[m - 1 - suffix]
  ) {
    removedMask[n - 1 - suffix] = false
    suffix++
  }

  const midN = n - prefix - suffix
  const midM = m - prefix - suffix
  if (midN > 0 && midM > 0) {
    if (midN * midM <= 2_000_000) {
      const cols = midM + 1
      const dp = new Uint32Array((midN + 1) * cols)
      for (let i = midN - 1; i >= 0; i--) {
        for (let j = midM - 1; j >= 0; j--) {
          if (before[prefix + i] === after[prefix + j]) {
            dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1
          } else {
            const down = dp[(i + 1) * cols + j]
            const right = dp[i * cols + (j + 1)]
            dp[i * cols + j] = down >= right ? down : right
          }
        }
      }
      let i = 0
      let j = 0
      while (i < midN && j < midM) {
        if (before[prefix + i] === after[prefix + j]) {
          removedMask[prefix + i] = false
          i++
          j++
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
          i++
        } else {
          j++
        }
      }
    } else {
      let j = 0
      for (let i = 0; i < midN; i++) {
        if (j < midM && before[prefix + i] === after[prefix + j]) {
          removedMask[prefix + i] = false
          j++
        }
      }
    }
  }

  const keepVisible = new Array<boolean>(n).fill(false)
  const contextRadius = 2
  for (let i = 0; i < n; i++) {
    if (!removedMask[i]) continue
    for (
      let j = Math.max(0, i - contextRadius);
      j <= Math.min(n - 1, i + contextRadius);
      j++
    ) {
      keepVisible[j] = true
    }
  }

  const lines: DiffLine[] = []
  let omitted = false
  for (let i = 0; i < n; i++) {
    if (!keepVisible[i]) {
      if (!omitted && lines.length > 0) {
        lines.push({ type: 'ellipsis' })
        omitted = true
      }
      continue
    }
    omitted = false
    lines.push({
      type: removedMask[i] ? 'remove' : 'context',
      lineNumber: i + 1,
      text: before[i],
    })
  }
  return lines
}

export function InstructionDiffModal({
  open,
  previews,
  activePluginNames = [],
  applying,
  onCancel,
  onConfirm,
}: {
  open: boolean
  previews: CleanInstructionFilePreview[]
  activePluginNames?: string[]
  applying: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const totalBlocks = previews.reduce(
    (sum, item) => sum + item.blockIds.length,
    0,
  )

  return (
    <Modal
      open={open}
      title="确认清理插件规则区块"
      width={760}
      onCancel={onCancel}
      onOk={onConfirm}
      okText={`确认清理（${totalBlocks} 处）`}
      cancelText="取消"
      okButtonProps={{
        danger: true,
        icon: <DeleteOutlined />,
        loading: applying,
        disabled: totalBlocks === 0,
      }}
      cancelButtonProps={{ disabled: applying }}
    >
      <div className="flex flex-col gap-4">
        <div className="text-xs text-[var(--aw-text-secondary)]">
          将从以下 {previews.length} 个平台全局规则文件中移除{' '}
          <strong className="text-[var(--aw-text)]">{totalBlocks}</strong>{' '}
          处插件规则区块；区块外的个人全局规则与其他工具内容保持原样。
        </div>

        {activePluginNames.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title="包含仍在生效的插件规则区块"
            description={`插件「${activePluginNames.join('、')}」当前仍在对应平台生效。清理后该插件的降级规则将停止生效；后续重新安装或更新插件时会再次写入。`}
          />
        )}

        <div className="flex flex-col gap-3 max-h-[58vh] overflow-y-auto pr-1">
          {previews.map((preview) => {
            const diffLines = buildRemovalDiff(
              preview.beforeText,
              preview.afterText,
            )
            return (
              <div
                key={`${preview.targetId}:${preview.path}`}
                className="rounded-lg border border-solid border-[var(--aw-border)] bg-[var(--aw-surface)] overflow-hidden"
              >
                <div className="px-3.5 py-2 border-b border-b-solid border-b-[var(--aw-divider)] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-[var(--aw-text)]">
                      {preview.targetName}
                    </span>
                    <code className="font-mono text-[var(--aw-text-muted)] truncate">
                      {shortenHomePath(preview.path)}
                    </code>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {preview.blockIds.map((id) => (
                      <Tag
                        key={id}
                        variant="filled"
                        color="red"
                        className="m-0! font-mono text-[11px]"
                      >
                        -{id}
                      </Tag>
                    ))}
                    {preview.willDeleteFile && (
                      <Tag
                        variant="filled"
                        color="gold"
                        className="m-0! text-[11px]"
                      >
                        清空后删除空文件
                      </Tag>
                    )}
                  </div>
                </div>

                <div className="font-mono text-[12px] leading-relaxed overflow-x-auto py-1">
                  {diffLines.map((line, index) => {
                    if (line.type === 'ellipsis') {
                      return (
                        <div
                          key={`ellipsis-${index}`}
                          className="px-3 py-0.5 text-[var(--aw-text-muted)] select-none"
                        >
                          ···
                        </div>
                      )
                    }
                    const isRemove = line.type === 'remove'
                    return (
                      <div
                        key={`${line.type}-${line.lineNumber}-${index}`}
                        className={`flex items-start px-3 py-0.5 whitespace-pre ${
                          isRemove
                            ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                            : 'text-[var(--aw-text-secondary)]'
                        }`}
                      >
                        <span className="w-9 shrink-0 text-right pr-3 select-none opacity-60 tabular-nums">
                          {line.lineNumber}
                        </span>
                        <span className="w-4 shrink-0 select-none font-semibold">
                          {isRemove ? '-' : ' '}
                        </span>
                        <span className="min-w-0">{line.text || ' '}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
