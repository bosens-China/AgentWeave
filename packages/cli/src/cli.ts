#!/usr/bin/env node
import { stripVTControlCharacters } from 'node:util'
import { errorHint, errorMessage } from './errors.js'
import { runCli } from './cli-runner.js'

function classifyCliError(error: unknown): {
  code: string
  message: string
  hint?: string
} {
  const raw = stripVTControlCharacters(errorMessage(error))
  const explicitHint = errorHint(error)
  const errCode =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : ''
  if (errCode.startsWith('ERR_PARSE_ARGS')) {
    const argHint = raw.includes('--text')
      ? '传入以 - 开头的值请使用等号格式，例如 --text="- 规则"'
      : '请运行 agentweave --help 查看合法选项格式'
    return { code: 'INVALID_ARGS', message: raw, hint: argHint }
  }
  if (raw.includes('显式传入 --yes')) {
    return {
      code: 'CONFIRMATION_REQUIRED',
      message: raw,
      hint: '非交互或 --json 模式下请追加 --yes',
    }
  }
  if (raw.includes('存在未解决的冲突项')) {
    return {
      code: 'REMOTE_CONFLICT',
      message: raw,
      hint: '请通过 --resolve KIND:ID=local|remote 或 --conflict local|remote 指定冲突保留版本',
    }
  }
  if (raw.includes('疑似明文密钥')) {
    return {
      code: 'SECRET_DETECTED',
      message: raw,
      hint: '建议改为 ${ENV_VAR} 占位符，或在确认安全后传入 --allow-secrets',
    }
  }
  if (raw.includes('与中央仓库资源重名') || raw.includes('重名冲突')) {
    return {
      code: 'CONFLICT',
      message: raw,
      hint: '覆盖中央仓库已有资源请传入 --replace <ID>',
    }
  }
  if (/请重新预览|请重新读取|已被其他操作更新/u.test(raw)) {
    return { code: 'STALE_REVISION', message: raw }
  }
  if (/找不到|不存在|未找到/u.test(raw)) {
    return { code: 'NOT_FOUND', message: raw }
  }
  return {
    code: 'CLI_ERROR',
    message: raw,
    ...(explicitHint && { hint: explicitHint }),
  }
}

function wantsJsonOutput(argv: string[]): boolean {
  const cliArgs = argv.slice(2)
  const sep = cliArgs.indexOf('--')
  const optionArgs = sep >= 0 ? cliArgs.slice(0, sep) : cliArgs
  return optionArgs.includes('--json')
}

runCli().catch((error) => {
  if (wantsJsonOutput(process.argv)) {
    console.log(
      JSON.stringify({ ok: false, error: classifyCliError(error) }, null, 2),
    )
  } else {
    const message = stripVTControlCharacters(errorMessage(error))
    const hint = errorHint(error)
    console.error(hint ? `${message}\n提示：${hint}` : message)
  }
  process.exitCode = 1
})
