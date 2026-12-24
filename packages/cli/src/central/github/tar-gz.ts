import {
  MAX_TAR_GZ_BYTES,
  MAX_TAR_GZ_FILES,
  parseTarGzBuffer,
} from '@agentweave/protocol/node'
import type { Tree } from '../../adapters/types.js'
import { validFilePath } from '../../adapters/files.js'

export const MAX_RELEASE_ARCHIVE_BYTES = MAX_TAR_GZ_BYTES

/**
 * Safely decodes a `.tar.gz` buffer directly into an in-memory Tree (`files` + `modes`).
 */
export async function readTarGzTree(
  gzBuffer: Buffer,
  {
    maxBytes = MAX_RELEASE_ARCHIVE_BYTES,
    maxExpandedBytes,
    maxFiles = MAX_TAR_GZ_FILES,
  }: {
    maxBytes?: number
    maxExpandedBytes?: number
    maxFiles?: number
  } = {},
): Promise<{ files: Tree['files']; modes: Record<string, number> }> {
  const { entries } = await parseTarGzBuffer(gzBuffer, {
    maxBytes,
    ...(maxExpandedBytes !== undefined && { maxExpandedBytes }),
    maxFiles,
    label: 'Release 归档',
    validatePath: validFilePath,
  })

  const files: Tree['files'] = Object.create(null)
  const modes: Record<string, number> = Object.create(null)
  const base64ByBuffer = new Map<Buffer, string>()

  for (const entry of entries) {
    if (entry.type !== 'file') continue
    let encoded = base64ByBuffer.get(entry.content)
    if (encoded === undefined) {
      encoded = entry.content.toString('base64')
      base64ByBuffer.set(entry.content, encoded)
    }
    files[entry.path] = encoded
    if ((entry.mode & 0o111) !== 0) modes[entry.path] = 0o755
  }

  return { files, modes }
}
