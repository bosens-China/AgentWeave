import type {
  ImportExcludeFilter,
  ImportIncludeFilter,
  RemoteImportChannelMode,
} from '@agentweave/protocol'
import { isAbsolute } from 'node:path'
import semver from 'semver'
import { normalizeRelativePath } from '../config-resolve.js'
import { resolveComponentFilter } from './filter.js'

export {
  assertSourceCompatibility,
  getCoreVersion,
  matchLocalOverride,
} from './compat.js'

const NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const GITHUB_SHORTHAND_PATTERN =
  /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(.+))?$/u

export type ResolvedPluginImport = {
  rawSource: string
  label: string
  lockKey: string
  requestedKey: string
  kind: 'local' | 'remote'
  localPath?: string
  remoteUrl?: string
  github?: { owner: string; repo: string }
  versionRange?: string
  tagPrefix?: string
  ref?: string
  dir?: string
  plugin?: string
  mode: RemoteImportChannelMode
  as?: string
  include?: ImportIncludeFilter
  exclude?: ImportExcludeFilter
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function resolveImportExclude(
  raw: unknown,
  label: string,
): ImportExcludeFilter | undefined {
  return resolveComponentFilter(raw, label, 'exclude')
}

function validateVersionRange(raw: string, label: string): string {
  const trimmed = raw.trim()
  const normalized = semver.validRange(trimmed, { includePrerelease: true })
  if (!trimmed || !normalized) {
    throw new Error(
      `${label} 的版本范围「${raw}」不符合 npm SemVer 规范（如需指定分支或提交请使用 #ref 或 ref 字段）`,
    )
  }
  return trimmed
}

function isLocalPathInput(source: string): boolean {
  return (
    source.startsWith('./') ||
    source.startsWith('../') ||
    source === '.' ||
    source === '..' ||
    (source.startsWith('file:') && !source.startsWith('file://')) ||
    isAbsolute(source) ||
    /^[A-Za-z]:[\\/]/u.test(source)
  )
}

function splitInlineSpec(raw: string): {
  base: string
  inlineVersion?: string
  inlineRef?: string
} {
  const trimmed = raw.trim()
  const hashIndex = trimmed.indexOf('#')
  if (hashIndex > 0) {
    return {
      base: trimmed.slice(0, hashIndex),
      inlineRef: trimmed.slice(hashIndex + 1).trim() || undefined,
    }
  }
  const atIndex = trimmed.lastIndexOf('@')
  if (atIndex > 0) {
    const schemeIdx = trimmed.indexOf('://')
    const isSshGit = /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:/u.test(trimmed)
    const minAtIndex =
      schemeIdx !== -1
        ? (() => {
            const pathStart = trimmed.indexOf('/', schemeIdx + 3)
            return pathStart === -1 ? trimmed.length : pathStart
          })()
        : isSshGit
          ? trimmed.indexOf(':')
          : 0
    if (atIndex > minAtIndex) {
      const basePart = trimmed.slice(0, atIndex)
      const afterAt = trimmed.slice(atIndex + 1).trim()
      if (basePart && !basePart.endsWith('/') && afterAt) {
        return { base: basePart, inlineVersion: afterAt }
      }
    }
  }
  return { base: trimmed }
}

function parseRemoteTarget(
  base: string,
  label: string,
): {
  rawSource: string
  remoteUrl: string
  github?: { owner: string; repo: string }
  inlineDir?: string
} {
  if (/^(?:https?:\/\/|file:\/\/|ssh:\/\/)/iu.test(base)) {
    const ghMatch =
      /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/iu.exec(
        base,
      )
    if (ghMatch) {
      return {
        rawSource: `${ghMatch[1]}/${ghMatch[2]}`,
        remoteUrl: `https://github.com/${ghMatch[1]}/${ghMatch[2]}.git`,
        github: { owner: ghMatch[1], repo: ghMatch[2] },
      }
    }
    return { rawSource: base, remoteUrl: base }
  }

  const sshGh =
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/iu.exec(
      base,
    )
  if (sshGh) {
    return {
      rawSource: `${sshGh[1]}/${sshGh[2]}`,
      remoteUrl: base,
      github: { owner: sshGh[1], repo: sshGh[2] },
    }
  }
  if (/^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:.+/u.test(base)) {
    return { rawSource: base, remoteUrl: base }
  }

  const shorthand = GITHUB_SHORTHAND_PATTERN.exec(base)
  if (shorthand) {
    const owner = shorthand[1]
    const repo = shorthand[2].replace(/\.git$/iu, '')
    const inlineDir = shorthand[3]
      ? normalizeRelativePath(shorthand[3], `${label}.dir`)
      : undefined
    return {
      rawSource: inlineDir
        ? `${owner}/${repo}/${inlineDir}`
        : `${owner}/${repo}`,
      remoteUrl: `https://github.com/${owner}/${repo}.git`,
      github: { owner, repo },
      ...(inlineDir && { inlineDir }),
    }
  }

  throw new Error(
    `${label} 来源格式无效：「${base}」（支持 owner/repo[@version|#ref]、Git URL 或 ./ ../ 本地目录）`,
  )
}

export function resolvePluginImports(raw: unknown): ResolvedPluginImport[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new Error('imports 必须是数组')
  }
  return raw.map((entry, index) => {
    const label = `imports[${index}]`
    const obj =
      typeof entry === 'string'
        ? { source: entry }
        : isRecord(entry)
          ? entry
          : null
    if (!obj || typeof obj.source !== 'string' || !obj.source.trim()) {
      throw new Error(`${label} 必须是来源字符串或包含 source 字段的对象`)
    }

    const rawInput = obj.source.trim()
    const { base, inlineVersion, inlineRef } = isLocalPathInput(rawInput)
      ? { base: rawInput.replace(/^file:/iu, '') }
      : splitInlineSpec(rawInput)

    if (obj.version !== undefined && typeof obj.version !== 'string') {
      throw new Error(`${label}.version 必须是字符串`)
    }
    if (
      obj.ref !== undefined &&
      (typeof obj.ref !== 'string' || !obj.ref.trim())
    ) {
      throw new Error(`${label}.ref 必须是非空字符串`)
    }
    if (inlineVersion && obj.version !== undefined) {
      throw new Error(
        `${label} 请勿同时在 source（@...）和 version 字段重复指定版本`,
      )
    }
    if (inlineRef && obj.ref !== undefined) {
      throw new Error(
        `${label} 请勿同时在 source（#...）和 ref 字段重复指定引用`,
      )
    }

    const rawVersion = (obj.version as string | undefined) ?? inlineVersion
    const ref = (obj.ref as string | undefined)?.trim() ?? inlineRef
    if (rawVersion !== undefined && ref !== undefined) {
      throw new Error(
        `${label} 不能同时指定 SemVer 版本范围（version）与固定 Git 引用（ref）`,
      )
    }
    const versionRange =
      rawVersion !== undefined
        ? validateVersionRange(rawVersion, label)
        : undefined
    const tagPrefix =
      obj.tagPrefix !== undefined && obj.tagPrefix !== ''
        ? typeof obj.tagPrefix === 'string' && obj.tagPrefix.trim()
          ? obj.tagPrefix.trim()
          : (() => {
              throw new Error(`${label}.tagPrefix 必须是非空字符串`)
            })()
        : undefined

    const explicitDir =
      obj.dir !== undefined && obj.dir !== ''
        ? typeof obj.dir === 'string'
          ? normalizeRelativePath(obj.dir, `${label}.dir`)
          : (() => {
              throw new Error(`${label}.dir 必须是字符串`)
            })()
        : undefined

    const plugin =
      obj.plugin !== undefined && obj.plugin !== ''
        ? typeof obj.plugin === 'string' &&
          NAMESPACE_PATTERN.test(obj.plugin.trim())
          ? obj.plugin.trim()
          : (() => {
              throw new Error(`${label}.plugin 必须是合法的插件名称`)
            })()
        : undefined

    const asName =
      obj.as !== undefined && obj.as !== ''
        ? typeof obj.as === 'string' && NAMESPACE_PATTERN.test(obj.as.trim())
          ? obj.as.trim()
          : (() => {
              throw new Error(
                `${label}.as 命名空间仅允许字母、数字、点、下划线和连字符`,
              )
            })()
        : undefined

    let mode: RemoteImportChannelMode = 'auto'
    if (obj.mode !== undefined) {
      if (obj.mode !== 'auto' && obj.mode !== 'release' && obj.mode !== 'git') {
        throw new Error(`${label}.mode 仅支持 auto、release 或 git`)
      }
      mode = obj.mode
    }
    const include = resolveComponentFilter(obj.include, label, 'include')
    const exclude = resolveImportExclude(obj.exclude, label)

    if (isLocalPathInput(rawInput)) {
      const localPath = explicitDir ? `${base}/${explicitDir}` : base
      return {
        rawSource: base,
        label: base,
        lockKey: `local:${localPath}`,
        requestedKey: versionRange ? `semver:${versionRange}` : 'local',
        kind: 'local',
        localPath,
        ...(versionRange && { versionRange }),
        ...(tagPrefix && { tagPrefix }),
        ...(plugin && { plugin }),
        mode,
        ...(asName && { as: asName }),
        ...(include && { include }),
        ...(exclude && { exclude }),
      }
    }

    const remote = parseRemoteTarget(base, label)
    if (remote.inlineDir && explicitDir) {
      throw new Error(
        `${label} 请勿同时在 source 路径与 dir 字段重复指定子目录`,
      )
    }
    const dir = explicitDir ?? remote.inlineDir
    const includeSkillsKey =
      Array.isArray(include?.skills) && include.skills.length
        ? [...include.skills].sort().join(',')
        : undefined
    const lockKey = [
      remote.github
        ? `github:${remote.github.owner}/${remote.github.repo}`
        : `git:${remote.remoteUrl}`,
      ...(dir ? [`dir=${dir}`] : []),
      ...(plugin ? [`plugin=${plugin}`] : []),
      ...(tagPrefix ? [`tagPrefix=${tagPrefix}`] : []),
      ...(includeSkillsKey ? [`skills=${includeSkillsKey}`] : []),
      ...(mode !== 'auto' ? [`mode=${mode}`] : []),
    ].join('?')

    return {
      rawSource: remote.rawSource,
      label: `${remote.rawSource}${versionRange ? `@${versionRange}` : ref ? `#${ref}` : ''}`,
      lockKey,
      requestedKey: versionRange
        ? `semver:${versionRange}`
        : ref
          ? `ref:${ref}`
          : 'HEAD',
      kind: 'remote',
      remoteUrl: remote.remoteUrl,
      ...(remote.github && { github: remote.github }),
      ...(versionRange && { versionRange }),
      ...(tagPrefix && { tagPrefix }),
      ...(ref && { ref }),
      ...(dir && { dir }),
      ...(plugin && { plugin }),
      mode,
      ...(asName && { as: asName }),
      ...(include && { include }),
      ...(exclude && { exclude }),
    }
  })
}
