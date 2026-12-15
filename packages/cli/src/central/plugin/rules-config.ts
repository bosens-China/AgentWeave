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
function staticFallback(text: string, json: boolean): boolean | undefined {
  try {
    const { program } = parse(json ? 'export default (' + text + ')' : text, {
      sourceType: 'module',
      plugins: ['typescript'],
    })
    const exported = program.body.find(
      (item) => item.type === 'ExportDefaultDeclaration',
    )
    if (!exported) return undefined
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
    const rules = property(config, 'rules')
    if (rules === undefined) return true
    const flag =
      object(rules) && rules.type === 'BooleanLiteral'
        ? rules
        : property(rules, 'fallbackToInstructions')
    if (flag === undefined) return true
    if (
      object(flag) &&
      flag.type === 'BooleanLiteral' &&
      typeof flag.value === 'boolean'
    )
      return flag.value
  } catch {
    // 无法静态确定的配置不允许写入全局文件。
  }
  return undefined
}

export function rulesFallbackEnabled(
  files: Files,
  warnings?: string[],
): boolean {
  const file = AGENTWEAVE_CONFIG_FILES.find((path) =>
    Object.hasOwn(files, path),
  )
  if (!file) return true
  const enabled = staticFallback(
    decodeBase64(files[file]),
    file.endsWith('.json'),
  )
  if (enabled === undefined)
    warnings?.push(`无法静态解析 ${file} 的规则设置，已跳过全局规则写入`)
  return enabled === true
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
