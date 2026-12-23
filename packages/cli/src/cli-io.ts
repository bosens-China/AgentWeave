import { suggestedLocalSelections } from '@agentweave/protocol'
import type {
  Api,
  ApiAction,
  ComparedCandidate,
  Selection,
  SyncPlan,
} from '@agentweave/protocol'
import { spawn } from 'node:child_process'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs, stripVTControlCharacters } from 'node:util'

export { help } from './cli-help.js'

export function parseCliArgs(args?: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      root: { type: 'string' },
      port: { type: 'string' },
      json: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      all: { type: 'boolean' },
      skip: { type: 'boolean' },
      resource: { type: 'string', multiple: true },
      replace: { type: 'string', multiple: true },
      'clean-shared-on': { type: 'string', multiple: true },
      'clean-duplicates-on': { type: 'string', multiple: true },
      'prefer-component-on': { type: 'string', multiple: true },
      'clean-shared': { type: 'boolean' },
      'clean-duplicates': { type: 'boolean' },
      'prefer-component': { type: 'string', multiple: true },
      'replace-shared': { type: 'boolean' },
      from: { type: 'string' },
      out: { type: 'string' },
      'plugin-version': { type: 'string' },
      marketplace: { type: 'boolean' },
      'no-marketplace': { type: 'boolean' },
      pack: { type: 'boolean' },
      'pack-out': { type: 'string' },
      update: { type: 'boolean' },
      override: { type: 'string', multiple: true },
      source: { type: 'string', short: 's', multiple: true },
      mode: { type: 'string' },
      release: { type: 'boolean' },
      ref: { type: 'string' },
      asset: { type: 'string' },
      'sub-path': { type: 'string' },
      target: { type: 'string', multiple: true },
      plugin: { type: 'string', multiple: true },
      raw: { type: 'boolean' },
      kind: { type: 'string', multiple: true },
      revision: { type: 'string' },
      overwrite: { type: 'boolean' },
      description: { type: 'string' },
      file: { type: 'string' },
      text: { type: 'string' },
      save: { type: 'boolean' },
      path: { type: 'string' },
      command: { type: 'string' },
      arg: { type: 'string', multiple: true },
      tag: { type: 'string', multiple: true },
      env: { type: 'string', multiple: true },
      header: { type: 'string', multiple: true },
      url: { type: 'string' },
      transport: { type: 'string' },
      'no-open': { type: 'boolean' },
      dev: { type: 'boolean' },
    },
  })
}

export type CliValues = ReturnType<typeof parseCliArgs>['values']
export type CliRun = <A extends ApiAction>(
  action: A,
  body?: Api[A]['request'] | Record<string, unknown>,
) => Promise<Api[A]['response']>

export type CliContext = {
  values: CliValues
  run: CliRun
  print: (value: unknown) => void
  question: (prompt: string) => Promise<string>
  confirm: (prompt: string) => Promise<boolean>
  chooseCandidates: (
    candidates: ComparedCandidate[],
    source: 'local' | 'github',
  ) => Promise<Selection[]>
  printPlan: (plan: Omit<SyncPlan, 'revision'>) => void
}

export function parseKeyValuePairs(
  entries: string[] | undefined,
  option: string,
): Record<string, string> | undefined {
  if (!entries?.length) return undefined
  const record: Record<string, string> = {}
  for (const entry of entries) {
    const separator = entry.indexOf('=')
    if (separator <= 0)
      throw new Error(`${option} 选项格式应为 KEY=VALUE，收到：${entry}`)
    record[entry.slice(0, separator)] = entry.slice(separator + 1)
  }
  return record
}

export function decodeResourceFile(encoded: string) {
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

export function openBrowser(url: string, print: (value: unknown) => void) {
  const launcher =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'rundll32.exe'
        : 'xdg-open'
  const args =
    process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  const child = spawn(launcher, args, { stdio: 'ignore', detached: true })
  child.on('error', () => print(`请在浏览器中打开 ${url}`))
  child.unref()
}

export type CliContextOptions = {
  write?: (line: string) => void
  isTTY?: boolean
}

export function createCliContext(
  values: CliValues,
  run: CliRun,
  options: CliContextOptions = {},
): CliContext {
  const write = options.write ?? ((line: string) => console.log(line))
  const interactive = options.isTTY ?? Boolean(stdin.isTTY && stdout.isTTY)

  function print(value: unknown): void {
    if (values.json) write(JSON.stringify(value, null, 2))
    else if (Array.isArray(value)) value.forEach((row) => print(row))
    else
      write(
        stripVTControlCharacters(String(value)).replace(
          /[\u0000-\u0008\u000b-\u001f\u007f]/g,
          '',
        ),
      )
  }

  async function question(prompt: string) {
    const line = createInterface({ input: stdin, output: stdout })
    try {
      return (await line.question(prompt)).trim()
    } finally {
      line.close()
    }
  }

  async function confirm(prompt: string) {
    if (values.yes) return true
    if (!interactive || values.json) {
      throw new Error('请在交互终端确认操作，或显式传入 --yes。')
    }
    return /^y(es)?$/i.test(await question(`${prompt} [y/N] `))
  }

  async function chooseCandidates(
    candidates: ComparedCandidate[],
    source: 'local' | 'github',
  ): Promise<Selection[]> {
    if (!candidates.length) return []
    const bulk = candidates.filter((candidate) => !candidate.builtin)
    function recommended() {
      return source === 'local'
        ? suggestedLocalSelections(candidates)
        : bulk.map(({ id }) => ({ id }))
    }
    if (values.yes) {
      if (
        bulk.some((c) => c.status === 'conflict' || c.componentConflict?.length)
      ) {
        throw new Error('发现重名冲突，请交互选择要保留的版本。')
      }
      return recommended()
    }
    if (!interactive || values.json) {
      throw new Error('请在交互终端选择导入项，或在无冲突时显式传入 --yes。')
    }
    candidates.forEach(
      (
        {
          resource,
          status,
          targetId,
          readers,
          physicalPath,
          componentConflict,
          builtin,
        },
        index,
      ) => {
        const label = componentConflict?.length
          ? '组件冲突：' + componentConflict.join('、')
          : { new: '新增', same: '合并来源', conflict: '重名冲突' }[status]
        print(
          `${index + 1}. ${resource.name}  ${resource.kind} · ${readers?.join('、') || targetId} · ${label}${physicalPath ? ' · ' + physicalPath : ''}${builtin ? ' · 内置' : ''}`,
        )
      },
    )
    const answer = await question(
      source === 'local'
        ? '输入序号逐项导入，all 采用网页默认勾选，回车跳过：'
        : '输入序号逐项导入，all 选择全部，回车跳过：',
    )
    if (!answer) return []
    if (
      /^all$/i.test(answer) &&
      bulk.some((c) => c.status === 'conflict' || c.componentConflict?.length)
    ) {
      throw new Error('有重名冲突，请用序号逐项选择保留的版本。')
    }
    if (/^all$/i.test(answer)) return recommended()
    const selected = [...new Set(answer.split(/[,，\s]+/).map(Number))].map(
      (index) => candidates[index - 1],
    )
    if (selected.some((row) => !row)) throw new Error('导入序号无效。')
    return selected.map(({ id, conflictWithRepository }) => ({
      id,
      replace: !!conflictWithRepository,
    }))
  }

  function printPlan({
    changes,
    notices = [],
    warnings,
    skillConflicts = [],
    affectedTargets,
    deliveries,
    tracking,
    choices,
    sharedCleanupPaths,
  }: Omit<SyncPlan, 'revision'>) {
    const labels = { add: '新增', overwrite: '覆盖', delete: '删除' }
    for (const d of deliveries ?? []) {
      if (d.method === 'protected') continue
      const notableItems = d.items.filter(
        (item) => item.result === 'skip' || item.result === 'conflict',
      )
      if (!notableItems.length) continue
      print(
        d.name +
          ' · ' +
          {
            package: '整包交付',
            components: '独立分发组件',
            protected: '保留原安装',
          }[d.method],
      )
      for (const item of notableItems)
        print(
          [
            item.key,
            {
              package: '随包提供',
              write: '写入',
              reuse: '复用已有',
              conflict: '冲突',
              skip: '跳过',
            }[item.result],
            item.path,
            item.reason,
          ]
            .filter(Boolean)
            .join(' · '),
        )
    }
    warnings
      .filter(
        (warning) =>
          !warning.includes('平台内置插件') &&
          !warning.includes('同名内置 MCP') &&
          !warning.includes('由平台维护，本次保留') &&
          !warning.includes('保留已有或共享副本') &&
          !warning.includes('共享 Skill 默认保留') &&
          !warning.includes('保留其他平台正在读取的') &&
          !warning.includes('引用并保留文件') &&
          !(
            skillConflicts.length > 0 &&
            warning.includes('散装 Skill 目录') &&
            warning.includes('同名')
          ),
      )
      .forEach((warning) => print(`提示  ${warning}`))
    for (const conflict of skillConflicts) {
      const contentLabel = conflict.sameContent ? '内容一致' : '内容不同'
      const linkLabel = conflict.isSymlink
        ? `，外部软链接${conflict.symlinkTarget ? ` → ${conflict.symlinkTarget}` : ''}`
        : ''
      print(
        `Skill 撞名冲突  ${conflict.skillName}（插件 ${conflict.pluginName}）  ${conflict.shadowedByPath}（${contentLabel}${linkLabel}，默认保留）`,
      )
    }
    if (skillConflicts.length) {
      print(
        '提示  如需清理目标私有目录中的同名重复 Skill 副本，可追加 --clean-duplicates（不会误删共享池 Skill）',
      )
    }
    if (affectedTargets.length > 1)
      print(`受影响的 Agent  ${affectedTargets.join('、')}`)
    const risks = {
      'local-only': '仅本地存在',
      'local-modified': '本地已修改',
      'both-modified': '中央与本地均已修改',
      unverified: '无共同基线',
    }
    for (const n of notices) {
      if (n.reason === 'protected' && n.management === 'builtin') continue
      if (n.reason === 'providedByPlugin') continue
      const reason =
        n.reason === 'protected'
          ? '平台保护'
          : `插件内容冲突  ${n.plugins.join('、')}`
      print(
        [
          reason,
          n.key,
          n.localRisk && risks[n.localRisk],
          n.path,
          n.affectedTargets?.join('、'),
        ]
          .filter(Boolean)
          .join('  '),
      )
    }
    for (const key of choices ?? [])
      print('可选择版本  --prefer-component ' + key)
    for (const path of sharedCleanupPaths ?? []) print('共享清理候选  ' + path)
    if (!changes.length)
      print(
        tracking
          ? '文件无需改动，应用后将记录组件来源。'
          : '当前没有待同步的变更。',
      )
    changes.forEach(({ action, kind, name, path, detail, localRisk }) => {
      const actionLabel =
        detail === 'unregister'
          ? '取消注册'
          : detail === 'update-block'
            ? '更新受管块（保留原内容）'
            : labels[action]
      print(
        `${actionLabel}  ${name} (${kind})  ${path}${localRisk ? '  ' + risks[localRisk] : ''}`,
      )
    })
  }

  return {
    values,
    run,
    print,
    question,
    confirm,
    chooseCandidates,
    printPlan,
  }
}
