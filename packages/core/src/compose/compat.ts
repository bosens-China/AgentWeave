import { SUPPORTED_PLUGIN_PROTOCOL_VERSIONS } from '@agentweave/protocol'
import semver from 'semver'
import { CORE_PACKAGE_VERSION } from '../adapter.js'
import type { PluginMeta } from '../types.js'
import type { ResolvedPluginImport } from './spec.js'

export function getCoreVersion(): string {
  return CORE_PACKAGE_VERSION
}

export function matchLocalOverride(
  spec: ResolvedPluginImport,
  overrides: Record<string, string>,
): string | undefined {
  const candidates = [
    spec.rawSource,
    ...(spec.github
      ? [
          `${spec.github.owner}/${spec.github.repo}`,
          `github:${spec.github.owner}/${spec.github.repo}`,
        ]
      : []),
    spec.lockKey,
    ...(spec.as ? [spec.as] : []),
  ]
  for (const key of candidates) {
    const mapped = overrides[key]
    if (typeof mapped === 'string' && mapped.trim()) {
      return mapped.trim()
    }
  }
  return undefined
}

export function assertSourceCompatibility(
  meta: PluginMeta,
  options: {
    originLabel: string
    versionRange?: string
    fallbackTagVersion?: string
    coreVersion?: string
  },
): void {
  const coreVer = options.coreVersion ?? getCoreVersion()

  if (meta.protocolVersion !== undefined) {
    if (
      !Number.isInteger(meta.protocolVersion) ||
      !(SUPPORTED_PLUGIN_PROTOCOL_VERSIONS as readonly number[]).includes(
        meta.protocolVersion,
      )
    ) {
      const supported = SUPPORTED_PLUGIN_PROTOCOL_VERSIONS.map(
        (v) => `v${v}`,
      ).join(' / ')
      throw new Error(
        `无法构建「${options.originLabel}」：该插件要求协议版本 v${String(meta.protocolVersion)}，当前构建器仅支持 ${supported}，请升级 @agentweave/core`,
      )
    }
  }

  if (meta.agentweave !== undefined) {
    const valid = semver.validRange(meta.agentweave, {
      includePrerelease: true,
    })
    if (!valid) {
      throw new Error(
        `插件「${options.originLabel}」声明的 agentweave 版本范围无效：「${meta.agentweave}」`,
      )
    }
    if (
      !semver.satisfies(coreVer, meta.agentweave, { includePrerelease: true })
    ) {
      throw new Error(
        `无法构建「${options.originLabel}」：该插件要求 @agentweave/core 版本满足「${meta.agentweave}」，当前构建器版本为 ${coreVer}`,
      )
    }
  }

  if (options.versionRange) {
    const rawVer = meta.version ?? options.fallbackTagVersion
    const cleaned = rawVer
      ? (semver.clean(rawVer) ?? semver.valid(rawVer))
      : null
    if (!cleaned) {
      throw new Error(
        `无法引入上游源「${options.originLabel}」：已声明版本范围「${options.versionRange}」，但上游 plugin.json 未提供有效的 SemVer 版本号`,
      )
    }
    if (!semver.satisfies(cleaned, options.versionRange)) {
      throw new Error(
        `无法引入上游源「${options.originLabel}」：上游实际版本为 ${cleaned}，超出当前声明的版本范围「${options.versionRange}」`,
      )
    }
  }
}
