import { Tooltip } from 'antd'
import type { Target } from '@agentweave/protocol'
import { transportNames } from '../sync-shared'

export function AgentCapabilities({
  target,
  baseline,
}: {
  target: Target
  baseline: string
}) {
  return (
    <>
      {(target.mcpTransports || target.instructionsPaths) && (
        <section className="flex flex-col gap-2">
          <div className="px-1 text-xs font-medium text-[var(--aw-text-muted)]">
            平台能力
          </div>
          <div className="rounded-xl bg-[var(--aw-surface)] border border-solid border-[var(--aw-border)] overflow-hidden">
            {target.mcpTransports && (
              <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <span className="text-[var(--aw-text-secondary)]">
                  MCP 连接方式
                </span>
                <Tooltip title={`MCP 协议基准版本 ${baseline}`}>
                  <span className="text-[var(--aw-text)]">
                    {target.mcpTransports
                      .map((transport) => transportNames[transport])
                      .join('、')}
                  </span>
                </Tooltip>
              </div>
            )}
            {target.instructionsPaths && (
              <div
                className={`flex items-start justify-between gap-4 px-4 py-3 text-sm ${
                  target.mcpTransports
                    ? 'border-t border-t-solid border-t-[var(--aw-divider)]'
                    : ''
                }`}
              >
                <span className="text-[var(--aw-text-secondary)] shrink-0">
                  全局指令路径
                </span>
                <div className="flex flex-col items-end gap-1 min-w-0">
                  {target.instructionsPaths.map((path) => (
                    <span
                      key={path}
                      className="text-xs font-mono text-[var(--aw-text-secondary)] wrap-anywhere text-right"
                    >
                      {path}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  )
}
