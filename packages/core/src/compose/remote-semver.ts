import semver from 'semver'
import type { RemoteGitRefs } from './remote-git.js'
import type { ResolvedPluginImport } from './spec.js'

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/iu

type ParsedSemverTag = {
  tagName: string
  version: string
  commit: string
  scoped: boolean
}

function parseSemverTags(
  tags: Map<string, string>,
  options?: { pluginName?: string; tagPrefix?: string },
): ParsedSemverTag[] {
  const parsed: ParsedSemverTag[] = []
  const explicitPrefix = options?.tagPrefix
  const prefixes = explicitPrefix
    ? [
        explicitPrefix,
        ...(explicitPrefix.endsWith('-') ? [`${explicitPrefix}v`] : []),
        ...(!explicitPrefix.endsWith('-') && !explicitPrefix.endsWith('-v')
          ? [`${explicitPrefix}-v`, `${explicitPrefix}-`]
          : []),
      ]
    : options?.pluginName
      ? [
          `${options.pluginName}-v`,
          `${options.pluginName}@`,
          `${options.pluginName}-`,
        ]
      : []

  for (const [tagName, commit] of tags.entries()) {
    let scoped = false
    let candidate = tagName
    for (const prefix of prefixes) {
      if (tagName.startsWith(prefix)) {
        candidate = tagName.slice(prefix.length)
        scoped = true
        break
      }
    }
    if (explicitPrefix && !scoped) continue
    const clean =
      semver.valid(candidate) ??
      semver.clean(candidate) ??
      (candidate.startsWith('v') || candidate.startsWith('V')
        ? semver.valid(candidate.slice(1))
        : null)
    if (clean) {
      parsed.push({ tagName, version: clean, commit, scoped })
    }
  }

  return parsed.sort((a, b) => {
    const cmp = semver.rcompare(a.version, b.version)
    if (cmp !== 0) return cmp
    if (a.scoped !== b.scoped) return a.scoped ? -1 : 1
    return a.tagName.localeCompare(b.tagName)
  })
}

export function selectRemoteRevision(
  spec: ResolvedPluginImport,
  refs: RemoteGitRefs,
): {
  commit: string
  resolvedRef?: string
  tagVersion?: string
  isTag: boolean
} {
  if (spec.ref) {
    if (COMMIT_SHA_PATTERN.test(spec.ref)) {
      return {
        commit: spec.ref.toLowerCase(),
        resolvedRef: spec.ref.toLowerCase(),
        isTag: false,
      }
    }
    const tagCommit = refs.tags.get(spec.ref)
    if (tagCommit) {
      const cleaned =
        semver.valid(spec.ref) ??
        (spec.ref.startsWith('v') ? semver.valid(spec.ref.slice(1)) : null)
      return {
        commit: tagCommit,
        resolvedRef: spec.ref,
        ...(cleaned && { tagVersion: cleaned }),
        isTag: true,
      }
    }
    const branchCommit = refs.branches.get(spec.ref)
    if (branchCommit) {
      return { commit: branchCommit, resolvedRef: spec.ref, isTag: false }
    }
    throw new Error(
      `远程仓库「${spec.rawSource}」未找到分支或标签「${spec.ref}」`,
    )
  }

  const semverTags = parseSemverTags(refs.tags, {
    pluginName: spec.plugin,
    tagPrefix: spec.tagPrefix,
  })

  if (spec.versionRange) {
    const matched = semverTags.find((item) =>
      semver.satisfies(item.version, spec.versionRange!),
    )
    if (matched) {
      return {
        commit: matched.commit,
        resolvedRef: matched.tagName,
        tagVersion: matched.version,
        isTag: true,
      }
    }
    if (semverTags.length > 0) {
      const available = [
        ...new Set(semverTags.map((item) => item.version)),
      ].slice(0, 6)
      throw new Error(
        `远程仓库「${spec.rawSource}」没有满足版本范围「${spec.versionRange}」的标签（可用版本：${available.join('、')}）`,
      )
    }
    if (refs.head) {
      return { commit: refs.head, resolvedRef: 'HEAD', isTag: false }
    }
    throw new Error(`远程仓库「${spec.rawSource}」为空，无法解析版本`)
  }

  const stableTag = semverTags.find(
    (item) => semver.prerelease(item.version) === null,
  )
  const chosenTag = stableTag ?? semverTags[0]
  if (chosenTag) {
    return {
      commit: chosenTag.commit,
      resolvedRef: chosenTag.tagName,
      tagVersion: chosenTag.version,
      isTag: true,
    }
  }
  if (refs.head) {
    return { commit: refs.head, resolvedRef: 'HEAD', isTag: false }
  }
  throw new Error(`远程仓库「${spec.rawSource}」没有可用的分支或标签`)
}
