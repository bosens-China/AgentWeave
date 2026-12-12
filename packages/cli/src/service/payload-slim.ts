import type { Api, Resource } from '@agentweave/protocol'
import { keyOf } from '../adapters/files.js'
import { newResource } from '../central/create.js'
import type { createRepository } from '../central/index.js'
import { RequestError, requiredString } from './helpers.js'

const MAX_INLINE_FILE_BYTES = 64 * 1024
const MAX_COMPONENT_INLINE_BYTES = 32 * 1024

const BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|ico|bmp|tiff?|avif|pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|woff2?|ttf|otf|eot|exe|dll|so|dylib|node|wasm|bin|mp3|wav|ogg|mp4|mov|avi|mkv|webm|sqlite3?|db|jar|class|pyc)$/iu

const CANDIDATE_PREVIEW_FILE_RE =
  /^(?:SKILL\.md|package\.json|(?:[^/]+\/)?plugin\.json)$/iu

export function isBinaryResourceFile(
  filePath: string,
  encodedBase64: string,
): boolean {
  if (BINARY_EXT_RE.test(filePath)) return true
  const bytes = Buffer.from(encodedBase64, 'base64')
  if (bytes.includes(0)) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return false
  } catch {
    return true
  }
}

function decodedByteLength(encodedBase64: string): number {
  const trimmed = encodedBase64.trim()
  if (!trimmed) return 0
  const padding = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

function decodeUtf8Text(
  filePath: string,
  encodedBase64: string,
): string | null {
  if (BINARY_EXT_RE.test(filePath)) return null
  const bytes = Buffer.from(encodedBase64, 'base64')
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function slimFilesMap(
  files: Record<string, string> | undefined,
  mode: 'candidate' | 'overview' | 'component',
): {
  files?: Record<string, string>
  fileCount?: number
  filePaths?: string[]
  binaryFiles?: string[]
  omittedFiles?: string[]
} {
  if (!files) return {}
  const allPaths = Object.keys(files).sort()
  if (!allPaths.length) return { files: {} }

  const maxBytes =
    mode === 'component' ? MAX_COMPONENT_INLINE_BYTES : MAX_INLINE_FILE_BYTES
  const kept: Record<string, string> = {}
  const binaryFiles: string[] = []
  const omittedFiles: string[] = []

  for (const filePath of allPaths) {
    const encoded = files[filePath]
    const size = decodedByteLength(encoded)
    const isBinary =
      size > maxBytes
        ? BINARY_EXT_RE.test(filePath) ||
          isBinaryResourceFile(filePath, encoded)
        : isBinaryResourceFile(filePath, encoded)
    if (isBinary) binaryFiles.push(filePath)

    const shouldKeep =
      !isBinary &&
      size <= maxBytes &&
      (mode === 'overview' ||
        (mode === 'candidate' && CANDIDATE_PREVIEW_FILE_RE.test(filePath)) ||
        (mode === 'component' && /^SKILL\.md$/iu.test(filePath)))

    if (shouldKeep) {
      kept[filePath] = encoded
    } else {
      omittedFiles.push(filePath)
    }
  }

  if (mode === 'overview' && omittedFiles.length === 0) {
    return { files }
  }

  return {
    files: kept,
    fileCount: allPaths.length,
    filePaths: allPaths,
    ...(binaryFiles.length ? { binaryFiles } : {}),
    ...(omittedFiles.length ? { omittedFiles } : {}),
  }
}

function slimResource(
  resource: Resource,
  mode: 'candidate' | 'overview',
): Resource {
  const fileInfo = slimFilesMap(resource.files, mode)
  const components = resource.components?.map((component) => {
    const compInfo = slimFilesMap(component.files, 'component')
    return {
      ...component,
      ...(component.files ? compInfo : {}),
    }
  })

  if (
    mode === 'overview' &&
    !fileInfo.omittedFiles?.length &&
    !components?.some((c) => c.omittedFiles?.length)
  ) {
    return resource
  }

  return {
    ...resource,
    ...(resource.files ? fileInfo : {}),
    ...(components ? { components } : {}),
  }
}

export function slimCandidateResource(resource: Resource): Resource {
  return slimResource(resource, 'candidate')
}

export function slimOverviewResource(resource: Resource): Resource {
  return slimResource(resource, 'overview')
}

type ResourceActionName =
  | 'save-resource'
  | 'create-resource'
  | 'delete-resource'
  | 'read-resource'
  | 'read-resource-file'
  | 'save-resource-file'

export function createResourceActions({
  repository,
  mutate,
}: {
  repository: ReturnType<typeof createRepository>
  mutate: <T>(fn: () => Promise<T>) => Promise<T>
}) {
  return {
    'save-resource': (body) =>
      mutate(() =>
        repository.save(body.resource, {
          replace: body.replace === true,
          fromFile: body.fromFile === true,
          revision:
            body.revision === undefined && body.replace !== true
              ? undefined
              : requiredString(body.revision, '资源版本'),
        }),
      ),
    'create-resource': (body) =>
      mutate(() => repository.save(newResource(body))),
    'delete-resource': (body) =>
      mutate(async () => {
        await repository.remove(requiredString(body.key, '资源标识'))
        return { removed: true as const }
      }),
    async 'read-resource'(body) {
      const key = requiredString(body.key, '资源标识')
      const snapshot = await repository.overview()
      const resource = snapshot.resources.find((item) => keyOf(item) === key)
      if (!resource) throw new RequestError(`未找到中央资源 ${key}。`, 404)
      return {
        resource,
        revision: snapshot.resourceRevisions[key],
      }
    },
    async 'read-resource-file'(body) {
      const key = requiredString(body.key, '资源标识')
      const path = requiredString(body.path, '文件路径')
      const snapshot = await repository.overview()
      const resource = snapshot.resources.find((item) => keyOf(item) === key)
      if (!resource) throw new RequestError(`未找到中央资源 ${key}。`, 404)
      if (!resource.files || !Object.hasOwn(resource.files, path))
        throw new RequestError(`资源 ${key} 不包含文件 ${path}。`, 404)
      const content = decodeUtf8Text(path, resource.files[path])
      return {
        path,
        binary: content === null,
        content,
      }
    },
    'save-resource-file': (body) =>
      mutate(async () => {
        const key = requiredString(body.key, '资源标识')
        const path = requiredString(body.path, '文件路径')
        const revision = requiredString(body.revision, '资源版本')
        if (typeof body.content !== 'string')
          throw new RequestError('文件内容必须是文本。')
        const snapshot = await repository.overview()
        const resource = snapshot.resources.find((item) => keyOf(item) === key)
        if (!resource) throw new RequestError(`未找到中央资源 ${key}。`, 404)
        const updated: Resource = {
          ...resource,
          files: {
            ...(resource.files ?? {}),
            [path]: Buffer.from(body.content, 'utf8').toString('base64'),
          },
        }
        const saved = await repository.save(updated, {
          replace: true,
          fromFile: true,
          revision,
        })
        return slimOverviewResource(saved)
      }),
  } satisfies {
    [K in ResourceActionName]: (
      body: Record<string, unknown>,
    ) => Promise<Api[K]['response']>
  }
}
