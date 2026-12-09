import { basename } from 'node:path'
import { applyFileOperations } from '../adapters/files.js'
import { scanTargets } from '../adapters/index.js'
import { patchMcpSource, previewMcpSource } from '../adapters/mcp/mcp-source.js'
import { RequestError, requiredString } from './helpers.js'
import type { createScanHelpers } from './scan.js'

export function createScanActions({
  home,
  repositoryRoot,
  scan,
  findScanSource,
  pluginFiles,
  scanSource,
  mutate,
}: ReturnType<typeof createScanHelpers> & {
  home: string
  repositoryRoot: string
  mutate: <T>(fn: () => Promise<T>) => Promise<T>
}) {
  return {
    scan: (body: Record<string, unknown>) =>
      body.record === true ? mutate(() => scan(body)) : scan(body),
    'list-scan-files': async (body: Record<string, unknown>) => {
      const source = findScanSource(requiredString(body.id, '资源标识'))
      return {
        files: (await pluginFiles(source)).sort((a, b) => a.localeCompare(b)),
      }
    },
    'read-scan-source': async (body: Record<string, unknown>) => {
      const source = await scanSource(
        findScanSource(requiredString(body.id, '资源标识')),
        body.path,
      )
      return {
        name:
          source.mcpId !== undefined
            ? `${source.mcpId} · ${basename(source.path)}`
            : source.plugin
              ? String(body.path)
              : basename(source.path),
        content:
          source.mcpId !== undefined && source.snapshot
            ? previewMcpSource(source.snapshot, source.mcpId)
            : source.content,
        revision: source.revision,
        ...(source.binary && { binary: true }),
        ...(source.readOnly && { readOnly: true }),
      }
    },
    'save-scan-source': (body: Record<string, unknown>) =>
      mutate(async () => {
        const origin = findScanSource(requiredString(body.id, '资源标识'))
        const current = await scanTargets({
          home,
          repositoryRoot,
          targetIds: [origin.targetId],
        })
        const verified = current.sources.find((item) => item.id === origin.id)
        if (!verified) throw new RequestError('资源已变化，请重新扫描。')
        if (verified.readOnly)
          throw new RequestError('内置资源由平台维护，导入原文件只供查看。')
        const source = await scanSource(verified, body.path)
        if (source.revision !== requiredString(body.revision, '文件版本'))
          throw new RequestError('文件已被修改，请重新打开后再保存。')
        if (typeof body.content !== 'string')
          throw new RequestError('文件内容无效。')
        if (source.binary) throw new RequestError('二进制文件不能在此编辑。')
        const text =
          source.mcpId !== undefined && source.snapshot
            ? patchMcpSource(source.snapshot, source.mcpId, body.content)
            : body.content
        await applyFileOperations(home, [
          {
            path: source.path,
            expected: source.expected,
            text,
            mode: source.mode,
          },
        ])
        return scan({}, origin)
      }),
  }
}
