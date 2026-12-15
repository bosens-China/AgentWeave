import {
  assertAdapterApiVersion,
  blockMarkers,
  pluginRuntimeSpec,
} from '@agentweave/core'
import type {
  ExternalAdapterConfig,
  ExternalMcpVariant,
  ExternalPluginHooksFormat,
  ExternalPluginRulesFormat,
  ExternalPluginSpec,
  PluginSupport,
} from '@agentweave/protocol'
import { checkName, object, validFilePath } from '../files.js'

export const BUILTIN_TARGET_IDS = new Set([
  'codex',
  'claude',
  'cursor',
  'antigravity',
])

const VALID_MCP_VARIANTS = new Set<ExternalMcpVariant>([
  'standard',
  'codex',
  'claude',
  'cursor',
  'antigravity',
  'opencode',
])

const VALID_PLUGIN_SUPPORTS = new Set<PluginSupport>([
  'full',
  'partial',
  'none',
])

const VALID_RULES_FORMATS = new Set<ExternalPluginRulesFormat>([
  'none',
  'antigravity',
  'cursor-mdc',
])

const VALID_HOOKS_FORMATS = new Set<ExternalPluginHooksFormat>([
  'none',
  'codex',
  'claude',
  'cursor',
  'antigravity',
  'portable',
])

const ADAPTER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PRIVATE_DIR_PATTERN = /^\.?[a-z0-9][a-z0-9._-]{0,63}$/
function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`${label} 必须是非空字符串`)
  return value.trim()
}

function optionalStringList(
  value: unknown,
  label: string,
): string[] | undefined {
  if (value === undefined) return undefined
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== 'string' || !item.trim())
  )
    throw new Error(`${label} 必须是非空字符串列表`)
  const list = [...new Set(value.map((item) => item.trim()))]
  return list.length ? list : undefined
}

export function validateExternalAdapter(input: unknown): ExternalAdapterConfig {
  if (!object(input)) throw new Error('平台插件必须导出配置对象')
  const rawId = optionalString(input.id, '平台 ID')
  if (!rawId || !ADAPTER_ID.test(rawId))
    throw new Error(
      '平台 ID 只能包含小写字母、数字、- 和 _，且需以字母或数字开头',
    )
  const id = checkName(rawId)
  if (BUILTIN_TARGET_IDS.has(id))
    throw new Error(`平台 ID「${id}」为内置平台保留名称`)
  const name = optionalString(input.name, '平台名称')
  if (!name) throw new Error('平台插件缺少平台名称')
  const root = optionalString(input.root, '配置根目录')
  if (!root) throw new Error('平台插件缺少 root 根目录')

  const skills = optionalString(input.skills, 'Skills 目录')
  const usesSharedSkills =
    input.usesSharedSkills === undefined
      ? undefined
      : Boolean(input.usesSharedSkills)
  const flatSkills =
    input.flatSkills === undefined ? undefined : Boolean(input.flatSkills)
  let instructions: string | string[] | undefined
  if (
    input.instructions !== undefined &&
    input.instructions !== null &&
    input.instructions !== ''
  ) {
    if (typeof input.instructions === 'string') {
      instructions = optionalString(input.instructions, '全局指令路径')
    } else if (Array.isArray(input.instructions)) {
      const list = optionalStringList(input.instructions, '全局指令路径列表')
      instructions = list ? (list.length === 1 ? list[0] : list) : undefined
    } else {
      throw new Error('全局指令路径必须是字符串或字符串列表')
    }
  }
  const instructionsBlockId = optionalString(
    input.instructionsBlockId,
    'instructionsBlockId',
  )
  if (instructionsBlockId) {
    blockMarkers(instructionsBlockId)
  }
  const privateDir = optionalString(input.privateDir, 'privateDir')
  if (privateDir && !PRIVATE_DIR_PATTERN.test(privateDir)) {
    throw new Error(`privateDir 必须是合法的目录名：${privateDir}`)
  }
  let instructionsLimit: number | undefined
  if (
    input.instructionsLimit !== undefined &&
    input.instructionsLimit !== null
  ) {
    if (
      typeof input.instructionsLimit !== 'number' ||
      !Number.isInteger(input.instructionsLimit) ||
      input.instructionsLimit <= 0
    )
      throw new Error('instructionsLimit 必须是正整数')
    instructionsLimit = input.instructionsLimit
  }

  let pluginSupport: PluginSupport | undefined
  if (input.pluginSupport !== undefined && input.pluginSupport !== null) {
    if (
      typeof input.pluginSupport !== 'string' ||
      !VALID_PLUGIN_SUPPORTS.has(input.pluginSupport as PluginSupport)
    ) {
      throw new Error('pluginSupport 仅支持 full、partial 或 none')
    }
    pluginSupport = input.pluginSupport as PluginSupport
  }

  const rawEntry = optionalString(input.entry, '插件入口 entry')
  let entry: string | undefined
  if (rawEntry) {
    const normalized = rawEntry.replace(/^\.\//u, '')
    if (!validFilePath(normalized))
      throw new Error(`entry 必须是插件目录内的相对文件路径：${rawEntry}`)
    entry = `./${normalized}`
  }

  let pluginSpec: ExternalPluginSpec | undefined
  if (input.pluginSpec !== undefined && input.pluginSpec !== null) {
    if (!object(input.pluginSpec)) throw new Error('pluginSpec 必须是对象')
    const installDir = optionalString(
      input.pluginSpec.installDir,
      'pluginSpec.installDir',
    )
    if (!installDir) throw new Error('pluginSpec.installDir 不能为空')
    const rawManifestPath = optionalString(
      input.pluginSpec.manifestPath,
      'pluginSpec.manifestPath',
    )
    if (
      rawManifestPath &&
      !validFilePath(rawManifestPath.replace(/^\.\//u, ''))
    ) {
      throw new Error(
        `pluginSpec.manifestPath 必须是相对文件路径：${rawManifestPath}`,
      )
    }
    const rawMcpPath = optionalString(
      input.pluginSpec.mcpPath,
      'pluginSpec.mcpPath',
    )
    if (rawMcpPath && !validFilePath(rawMcpPath.replace(/^\.\//u, ''))) {
      throw new Error(`pluginSpec.mcpPath 必须是相对文件路径：${rawMcpPath}`)
    }
    let mcpVariant: ExternalMcpVariant | undefined
    if (
      input.pluginSpec.mcpVariant !== undefined &&
      input.pluginSpec.mcpVariant !== null
    ) {
      const candidate = input.pluginSpec.mcpVariant as ExternalMcpVariant
      if (!VALID_MCP_VARIANTS.has(candidate)) {
        throw new Error(
          `pluginSpec.mcpVariant 不支持：${String(input.pluginSpec.mcpVariant)}`,
        )
      }
      mcpVariant = candidate
    }
    const rootVariable = optionalString(
      input.pluginSpec.rootVariable,
      'pluginSpec.rootVariable',
    )
    let supportsAgents: boolean | undefined
    if (input.pluginSpec.supportsAgents !== undefined) {
      if (typeof input.pluginSpec.supportsAgents !== 'boolean') {
        throw new Error('pluginSpec.supportsAgents 必须是布尔值')
      }
      supportsAgents = input.pluginSpec.supportsAgents
    }
    let rulesFormat: ExternalPluginRulesFormat | undefined
    if (
      input.pluginSpec.rulesFormat !== undefined &&
      input.pluginSpec.rulesFormat !== null
    ) {
      const candidate = input.pluginSpec
        .rulesFormat as ExternalPluginRulesFormat
      if (!VALID_RULES_FORMATS.has(candidate)) {
        throw new Error(
          `pluginSpec.rulesFormat 仅支持 none、antigravity 或 cursor-mdc`,
        )
      }
      rulesFormat = candidate
    }
    let hooksFormat: ExternalPluginHooksFormat | undefined
    if (
      input.pluginSpec.hooksFormat !== undefined &&
      input.pluginSpec.hooksFormat !== null
    ) {
      const candidate = input.pluginSpec
        .hooksFormat as ExternalPluginHooksFormat
      if (!VALID_HOOKS_FORMATS.has(candidate)) {
        throw new Error(
          `pluginSpec.hooksFormat 仅支持 none、codex、claude、cursor、antigravity 或 portable`,
        )
      }
      hooksFormat = candidate
    }
    const rawHooksPath = optionalString(
      input.pluginSpec.hooksPath,
      'pluginSpec.hooksPath',
    )
    if (rawHooksPath && !validFilePath(rawHooksPath.replace(/^\.\//u, ''))) {
      throw new Error(`pluginSpec.hooksPath 必须是插件包内相对路径`)
    }
    const allowedManifestFields = optionalStringList(
      input.pluginSpec.allowedManifestFields,
      'pluginSpec.allowedManifestFields',
    )
    const specPrivateDir = optionalString(
      input.pluginSpec.privateDir,
      'pluginSpec.privateDir',
    )
    if (specPrivateDir && !PRIVATE_DIR_PATTERN.test(specPrivateDir)) {
      throw new Error(
        `pluginSpec.privateDir 必须是合法的目录名：${specPrivateDir}`,
      )
    }
    let mergeManifest: boolean | undefined
    if (input.pluginSpec.mergeManifest !== undefined) {
      if (typeof input.pluginSpec.mergeManifest !== 'boolean') {
        throw new Error('pluginSpec.mergeManifest 必须是布尔值')
      }
      mergeManifest = input.pluginSpec.mergeManifest
    }
    pluginSpec = {
      installDir,
      ...(rawManifestPath && {
        manifestPath: rawManifestPath.replace(/^\.\//u, ''),
      }),
      ...(rawMcpPath && { mcpPath: rawMcpPath.replace(/^\.\//u, '') }),
      ...(mcpVariant && { mcpVariant }),
      ...(rootVariable && { rootVariable }),
      ...pluginRuntimeSpec(input.pluginSpec),
      ...(supportsAgents !== undefined && { supportsAgents }),
      ...(rulesFormat && { rulesFormat }),
      ...(hooksFormat && { hooksFormat }),
      ...(rawHooksPath && {
        hooksPath: rawHooksPath.replace(/^\.\//u, ''),
      }),
      ...(allowedManifestFields && { allowedManifestFields }),
      ...(specPrivateDir && { privateDir: specPrivateDir }),
      ...(mergeManifest !== undefined && { mergeManifest }),
    }
  }

  if (pluginSpec && (!pluginSupport || pluginSupport === 'none')) {
    pluginSupport = 'full'
  }
  if (!entry && pluginSupport === 'partial') {
    throw new Error('pluginSupport 为 partial 时必须在 TS 插件中提供运行时钩子')
  }
  if (!entry && !pluginSpec && pluginSupport === 'full') {
    throw new Error(
      'pluginSupport 为 full 时必须提供 pluginSpec 或在 TS 插件中提供运行时钩子',
    )
  }

  let mcp: ExternalAdapterConfig['mcp']
  if (input.mcp !== undefined && input.mcp !== null) {
    if (!object(input.mcp)) throw new Error('mcp 配置必须是对象')
    const path = optionalString(input.mcp.path, 'MCP 配置文件路径')
    if (!path) throw new Error('mcp.path 不能为空')
    const key = optionalString(input.mcp.key, 'MCP 配置键名') ?? 'mcpServers'
    const format = input.mcp.format ?? 'jsonc'
    if (format !== 'jsonc' && format !== 'toml')
      throw new Error('mcp.format 仅支持 jsonc 或 toml')
    const variant = (input.mcp.variant ?? 'standard') as ExternalMcpVariant
    if (!VALID_MCP_VARIANTS.has(variant))
      throw new Error(`不支持的 MCP 变体：${String(input.mcp.variant)}`)
    mcp = { path, key, format, variant }
  }

  const detectCommands = optionalStringList(
    input.detectCommands,
    'detectCommands',
  )
  const detectPaths = optionalStringList(input.detectPaths, 'detectPaths')
  const npmPackage = optionalString(input.npmPackage, 'npmPackage')
  const npmVersion = optionalString(input.npmVersion, 'npmVersion')
  const platformVersion = optionalString(
    input.platformVersion,
    'platformVersion',
  )
  const homepage = optionalString(input.homepage, 'homepage')
  const apiVersion =
    input.apiVersion !== undefined
      ? assertAdapterApiVersion({
          id,
          name,
          apiVersion: input.apiVersion,
          npmPackage,
          homepage,
        })
      : undefined

  return {
    ...(apiVersion !== undefined && { apiVersion }),
    id,
    name,
    root,
    ...(skills && { skills }),
    ...(usesSharedSkills !== undefined && { usesSharedSkills }),
    ...(flatSkills !== undefined && { flatSkills }),
    ...(instructions && { instructions }),
    ...(instructionsLimit !== undefined && { instructionsLimit }),
    ...(instructionsBlockId && { instructionsBlockId }),
    ...(privateDir && { privateDir }),
    pluginSupport: pluginSupport ?? 'none',
    ...(pluginSpec && { pluginSpec }),
    ...(entry && { entry }),
    ...(npmPackage && { npmPackage }),
    ...(npmVersion && { npmVersion }),
    ...(platformVersion && { platformVersion }),
    ...(homepage && { homepage }),
    ...(mcp && { mcp }),
    ...(detectCommands && { detectCommands }),
    ...(detectPaths && { detectPaths }),
  }
}
