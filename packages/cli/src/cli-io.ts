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

export const help = `AgentWeave

  agentweave                           首次导入或查看状态
  agentweave ui [--no-open]             打开本地网页
  agentweave capabilities --json        查询 CLI 兼容版本和接入能力
  agentweave build [DIR] [--out DIR] [--target AGENT ...] [--plugin-version VER] [--marketplace|--no-marketplace] [--pack [--pack-out FILE]]  构建静态产物
  agentweave pack [BUILD_DIR] [--out FILE]  打包 Release 分发归档（默认 ./agentweave-dist.tar.gz）
  agentweave distribute --from DIR --target AGENT [--apply]
  agentweave init [--skip]              扫描并选择导入资源（--skip 跳过首次导入）
  agentweave scan [AGENT ...] [--kind KIND ...] [--all]
                                         查看待导入资源、异常项与已移除项（--all 含已导入/内置项）
  agentweave source files ID             查看扫描到的插件文件列表（支持 8 位短 ID 前缀）
  agentweave source read ID [--path FILE]
  agentweave source save ID --file FILE [--path FILE] --revision REV [--yes]
  agentweave import ID ...               导入指定资源（支持 8 位短 ID 前缀，--replace ID 显式覆盖）
  agentweave list [KIND]                 列出中央资源（可按 skill/mcp/plugin/instructions 过滤）
  agentweave show KIND:ID [--file FILE]  查看中央资源详情（--json 可导出完整 JSON）
  agentweave rules show                  查看中央仓库全局规则（store/AGENTS.md）
  agentweave rules set (--file FILE | --text TEXT)
                                         保存全局规则到中央仓库
  agentweave rules import AGENT [--save] 从指定平台导入全局规则（--save 直接存入中央仓库）
  agentweave rules sync [AGENT ...] [--target AGENT ...] [--apply]
                                         预览或分发全局规则到本机已安装平台
  agentweave rules inspect [AGENT ...] [--target AGENT ...] [--raw]
                                         查看各平台当前全局规则文件及插件规则区块状态
  agentweave rules clean [AGENT ...] [--target AGENT ...] [--plugin NAME ...] [--apply] [--yes]
                                         预览或清理全局规则文件中的插件规则区块（默认仅清理残留）
  agentweave plugin cleanup [--target AGENT ...] [--plugin NAME ...] [--dry-run] [--yes] [--json]  预览或清理各平台已核实的旧插件残留目录
  agentweave create skill ID --description TEXT --file FILE [--tag TAG ...]
  agentweave create mcp ID --command PROGRAM [--arg ARG ...] [--env KEY=VALUE ...] [--tag TAG ...]
  agentweave create mcp ID --url URL [--transport streamable-http|sse] [--header KEY=VALUE ...] [--tag TAG ...]
  agentweave create instructions ID --file FILE [--tag TAG ...]
  agentweave save FILE [--overwrite]     从 JSON 保存资源，覆盖使用导出版本或 --revision REV
  agentweave remove KIND:ID              删除中央资源
  agentweave targets [AGENT]             查看 Agent 和支持的类型
  agentweave adapter list                列出已接入的外部平台适配器与加载诊断
  agentweave adapter search [KEYWORD]    从 npm 搜索 @agentweave/adapter-* / agentweave-adapter-* 平台适配器
  agentweave adapter add SOURCE          接入外部平台适配器（npm 包名、本地 TS 文件或目录）
  agentweave adapter remove ID           移除外部平台适配器
  agentweave profile [AGENT [KIND ...]]  查看或设置启动时检查的类型（省略类型则清除）
  agentweave sync AGENT [KIND ...]       预览类别同步（--resource KIND:ID 可省略 KIND；插件与全局 Skills/MCP 独立分发）
  同批多插件拆包冲突可用 --prefer-component plugin:ID/skill:ID 选择版本；--clean-shared 清理共享文件，--clean-duplicates 清理私有目录与共享池重复
  agentweave sync --all [--target AGENT ...] [--apply]
                                         向多个或全部已检测 Agent 分发中央仓库资源
  agentweave github list                 列出已添加的 GitHub 来源
  agentweave github preview URL [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR]
                                         预览 GitHub 来源中的可导入资源（支持 owner/repo、分支与 Releases）
  agentweave github add URL [ID ...] [--mode auto|git|release] [--release] [--ref REF] [--asset FILE] [--sub-path DIR]
                                         把 GitHub 资源加入中央仓库（--replace ID 覆盖冲突）
  agentweave github check                检查已添加的 GitHub 来源
  agentweave github sync SOURCE_ID [--yes] [--replace-shared]
  agentweave check-update                检查 AgentWeave 版本更新
  同步可按平台授权 --clean-shared-on AGENT、--clean-duplicates-on AGENT、--prefer-component-on AGENT=组件键
  agentweave status                      查看本机与跨平台同步状态

全局选项  --root PATH  --json  --yes  --help  --version
资源类型  skill  mcp  instructions  plugin`

export function parseCliArgs() {
  return parseArgs({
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

export function createCliContext(values: CliValues, run: CliRun): CliContext {
  function print(value: unknown): void {
    if (values.json) console.log(JSON.stringify(value, null, 2))
    else if (Array.isArray(value)) value.forEach((row) => print(row))
    else
      console.log(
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
    if (!stdin.isTTY || !stdout.isTTY || values.json) {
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
    if (!stdin.isTTY || !stdout.isTTY || values.json) {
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
          !warning.includes('引用并保留文件'),
      )
      .forEach((warning) => print(`提示  ${warning}`))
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
