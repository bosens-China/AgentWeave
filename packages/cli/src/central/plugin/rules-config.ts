import {
  AGENTWEAVE_CONFIG_FILES,
  decodeBase64,
  encodeJson,
} from '@agentweave/core'
import { parse } from '@babel/parser'
import { object } from '../../adapters/files.js'

type Files = Record<string, string>

function unwrap(node: unknown): unknown {
  while (
    object(node) &&
    ['TSAsExpression', 'TSSatisfiesExpression'].includes(String(node.type))
  ) {
    node = node.expression
  }
  return node
}

// 从后向前找最终生效的属性。动态键或展开可能覆盖前面的值。
function property(node: unknown, name: string): unknown {
  if (
    !object(node) ||
    node.type !== 'ObjectExpression' ||
    !Array.isArray(node.properties)
  )
    return null
  for (const prop of [...node.properties].reverse()) {
    if (!object(prop) || prop.computed || !object(prop.key)) return null
    if ((prop.key.name ?? prop.key.value) === name) return unwrap(prop.value)
  }
  return undefined
}

// 导入的代码不可信，只读取字面量，不能用构建端的模块加载器。
function staticAnalyzeConfig(
  text: string,
  json: boolean,
): { rulesFallback?: boolean; hasImports?: boolean } {
  try {
    const { program } = parse(json ? 'export default (' + text + ')' : text, {
      sourceType: 'module',
      plugins: ['typescript'],
    })
    const exported = program.body.find(
      (item) => item.type === 'ExportDefaultDeclaration',
    )
    if (!exported) return {}
    let config = unwrap(exported.declaration)
    if (
      object(config) &&
      config.type === 'CallExpression' &&
      object(config.callee) &&
      config.callee.name === 'defineConfig' &&
      Array.isArray(config.arguments)
    ) {
      config = unwrap(config.arguments[0])
    }
    const importsNode = property(config, 'imports')
    const hasImports =
      object(importsNode) &&
      importsNode.type === 'ArrayExpression' &&
      Array.isArray(importsNode.elements) &&
      importsNode.elements.length > 0

    const rules = property(config, 'rules')
    if (rules === undefined) return { rulesFallback: true, hasImports }
    const flag =
      object(rules) && rules.type === 'BooleanLiteral'
        ? rules
        : property(rules, 'fallbackToInstructions')
    if (flag === undefined) return { rulesFallback: true, hasImports }
    if (
      object(flag) &&
      flag.type === 'BooleanLiteral' &&
      typeof flag.value === 'boolean'
    ) {
      return { rulesFallback: flag.value, hasImports }
    }
    return { hasImports }
  } catch {
    // 无法静态确定的配置不允许写入全局文件。
    return {}
  }
}

export function rulesFallbackEnabled(
  files: Files,
  warnings?: string[],
): boolean {
  const file = AGENTWEAVE_CONFIG_FILES.find((path) =>
    Object.hasOwn(files, path),
  )
  if (!file) return true
  const analyzed = staticAnalyzeConfig(
    decodeBase64(files[file]),
    file.endsWith('.json'),
  )
  if (analyzed.hasImports) {
    warnings?.push(
      `检测到 ${file} 声明了跨仓聚合 imports；源码导入仅包含当前仓库顶层组件，请先运行 build 构建或从 Release 归档导入完整合包插件`,
    )
  }
  if (analyzed.rulesFallback === undefined)
    warnings?.push(`无法静态解析 ${file} 的规则设置，已跳过全局规则写入`)
  return analyzed.rulesFallback === true
}

// agentweave/ 的上级配置不随源码子树入库。仅带入规则开关，避免复制可执行配置。
export function inheritRulesConfig(
  files: Files,
  directory: string,
  scoped: Files,
  warnings?: string[],
) {
  if (AGENTWEAVE_CONFIG_FILES.some((file) => Object.hasOwn(scoped, file)))
    return scoped
  const parent = directory.endsWith('/agentweave')
    ? directory.slice(0, -'agentweave'.length)
    : ''
  const local: Files = {}
  for (const name of AGENTWEAVE_CONFIG_FILES) {
    if (parent && Object.hasOwn(files, parent + name))
      local[name] = files[parent + name]
  }
  if (
    !rulesFallbackEnabled(Object.keys(local).length ? local : files, warnings)
  ) {
    scoped['agentweave.config.json'] = encodeJson({ rules: false })
  }
  return scoped
}
