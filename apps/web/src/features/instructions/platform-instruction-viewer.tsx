import { useEffect, useMemo, useRef } from 'react'
import { Alert, Empty, Tag } from 'antd'
import { FileTextOutlined } from '@ant-design/icons'
import type { TargetInstructionFileSnapshot } from '@agentweave/protocol'
import { shortenHomePath } from './instruction-paths'

function findPersonalBlockRange(
  lines: string[],
): { startLine: number; endLine: number } | null {
  let startLine: number | null = null
  for (let i = 0; i < lines.length; i++) {
    if (
      startLine === null &&
      /^\s*<!--\s*agentweave:start\s*-->\s*$/u.test(lines[i])
    ) {
      startLine = i + 1
    } else if (
      startLine !== null &&
      /^\s*<!--\s*agentweave:end\s*-->\s*$/u.test(lines[i])
    ) {
      return { startLine, endLine: i + 1 }
    }
  }
  return null
}

function lineHighlightClass(
  line: string,
  file: TargetInstructionFileSnapshot,
  lineNumber: number,
  personalRange: { startLine: number; endLine: number } | null,
): string {
  for (const block of file.pluginBlocks) {
    if (lineNumber >= block.startLine && lineNumber <= block.endLine) {
      if (block.status === 'orphaned') {
        return 'bg-red-500/10 text-[var(--aw-text)]'
      }
      if (block.status === 'disabled' || block.status === 'unverified') {
        return 'bg-amber-500/10 text-[var(--aw-text)]'
      }
      return 'bg-emerald-500/8 text-[var(--aw-text)]'
    }
  }
  if (
    personalRange &&
    lineNumber >= personalRange.startLine &&
    lineNumber <= personalRange.endLine
  ) {
    const isMarker =
      lineNumber === personalRange.startLine ||
      lineNumber === personalRange.endLine
    return isMarker
      ? 'bg-indigo-500/14 text-indigo-700 dark:text-indigo-300 font-medium'
      : 'bg-indigo-500/6 text-[var(--aw-text)]'
  }
  if (/^\s*<!--\s*[a-z0-9._-]+:(?:start|end)\s*-->\s*$/iu.test(line)) {
    return 'bg-[var(--aw-subtle)]/70 text-[var(--aw-text-muted)] italic'
  }
  return 'text-[var(--aw-text-secondary)]'
}

export function PlatformInstructionViewer({
  file,
  scrollToLine,
}: {
  file: TargetInstructionFileSnapshot
  scrollToLine: { fileKey: string; line: number; seq: number } | null
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const fileKey = `${file.targetId}:${file.path}`

  const lines = useMemo(
    () =>
      file.exists ? file.rawContent.replace(/\r\n/g, '\n').split('\n') : [],
    [file.exists, file.rawContent],
  )
  const personalRange = useMemo(() => findPersonalBlockRange(lines), [lines])

  useEffect(() => {
    if (!scrollToLine || scrollToLine.fileKey !== fileKey) return
    const container = containerRef.current
    if (!container) return
    const target = container.querySelector<HTMLElement>(
      `[data-line="${scrollToLine.line}"]`,
    )
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [fileKey, scrollToLine])

  return (
    <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden flex flex-col min-w-0">
      <div className="px-4 py-2.5 border-b border-b-solid border-b-[var(--aw-divider)] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <FileTextOutlined className="text-[var(--aw-text-muted)] shrink-0" />
          <span className="font-medium text-[var(--aw-text)] shrink-0">
            {file.targetName}
          </span>
          <code className="font-mono text-[var(--aw-text-muted)] truncate">
            {shortenHomePath(file.path)}
          </code>
          {file.managed && (
            <Tag
              variant="filled"
              color="blue"
              className="m-0! text-[11px] shrink-0"
            >
              含个人规则区块
            </Tag>
          )}
        </div>
        <span className="text-[var(--aw-text-muted)] tabular-nums shrink-0">
          {file.exists
            ? `${lines.length} 行 · ${file.rawContent.length} 字符`
            : '文件尚未创建'}
        </span>
      </div>

      {file.error && (
        <div className="p-3 pb-0">
          <Alert
            type="warning"
            showIcon
            title="文件存在区块标记异常"
            description={file.error}
          />
        </div>
      )}

      {!file.exists ? (
        <div className="py-14">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="该平台尚未创建全局规则文件"
          />
        </div>
      ) : !file.rawContent.trim() ? (
        <div className="py-14">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="文件内容为空"
          />
        </div>
      ) : (
        <div
          ref={containerRef}
          className="font-mono text-[12.5px] leading-relaxed overflow-x-auto max-h-[62vh] overflow-y-auto py-2"
        >
          {lines.map((line, index) => {
            const lineNumber = index + 1
            return (
              <div
                key={lineNumber}
                data-line={lineNumber}
                className={`flex items-start px-3 py-0.5 whitespace-pre ${lineHighlightClass(
                  line,
                  file,
                  lineNumber,
                  personalRange,
                )}`}
              >
                <span className="w-10 shrink-0 text-right pr-3 select-none opacity-45 tabular-nums">
                  {lineNumber}
                </span>
                <span className="min-w-0">{line || ' '}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
