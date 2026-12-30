import { spawn } from 'node:child_process'
import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { optional } from '../adapters/files.js'
import { errorCode } from '../errors.js'
import { ensureManagedGitFiles } from './git-tree.js'

export { ensureManagedGitFiles, readCommitStoreTree } from './git-tree.js'

export type GitExecResult = {
  code: number
  stdout: Buffer
  stderr: string
}

export function runGitRaw(
  args: string[],
  {
    cwd,
    input,
    timeoutMs = 30_000,
    allowFailure = false,
  }: {
    cwd: string
    input?: string
    timeoutMs?: number
    allowFailure?: boolean
  },
): Promise<GitExecResult> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
    }
    const child = spawn('git', args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const outChunks: Buffer[] = []
    const errChunks: Buffer[] = []
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))
    child.stdin.on('error', () => {})
    child.stdin.end(input)

    child.on('error', (error) => {
      clearTimeout(timer)
      reject(
        errorCode(error) === 'ENOENT'
          ? new Error('远程 Git 同步需要在 PATH 中安装 Git。')
          : error,
      )
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      const exitCode = code ?? 1
      const stdout = Buffer.concat(outChunks)
      const stderr = Buffer.concat(errChunks).toString('utf8').trim()
      if (timedOut) {
        reject(new Error(`Git 命令执行超时（git ${args[0] ?? ''}），请检查网络连接。`))
        return
      }
      if (exitCode !== 0 && !allowFailure) {
        const authHint =
          /Authentication failed|Permission denied \(publickey\)|could not read Username|Repository not found/iu.test(
            stderr,
          )
            ? '（请检查仓库地址、SSH 密钥或 Git 凭据管理器登录状态）'
            : ''
        reject(
          new Error(
            stderr
              ? `Git 命令失败（git ${args[0] ?? ''}）：${stderr}${authHint}`
              : `Git 命令失败（git ${args[0] ?? ''}，退出码 ${exitCode}）。`,
          ),
        )
        return
      }
      resolve({ code: exitCode, stdout, stderr })
    })
  })
}

export async function runGit(
  args: string[],
  options: { cwd: string; input?: string; timeoutMs?: number },
): Promise<string> {
  const { stdout } = await runGitRaw(args, options)
  return stdout.toString('utf8').trim()
}

export async function isGitRepo(repoRoot: string): Promise<boolean> {
  const info = await optional(lstat, join(repoRoot, '.git'))
  return Boolean(info && (info.isDirectory() || info.isFile()))
}

export async function lsRemoteHead(
  cwd: string,
  url: string,
  preferredBranch?: string,
): Promise<{ empty: boolean; branch: string; commit?: string }> {
  const { stdout } = await runGitRaw(['ls-remote', '--symref', url, 'HEAD', 'refs/heads/*'], {
    cwd,
    timeoutMs: 25_000,
  })
  const lines = stdout
    .toString('utf8')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)

  let defaultBranch: string | undefined
  const heads = new Map<string, string>()
  for (const line of lines) {
    const sym = /^ref:\s+refs\/heads\/([^\t\s]+)\s+HEAD$/u.exec(line)
    if (sym) {
      defaultBranch = sym[1]
      continue
    }
    const head = /^([0-9a-f]{40,64})\s+refs\/heads\/(.+)$/u.exec(line)
    if (head) heads.set(head[2], head[1])
  }

  if (preferredBranch) {
    const commit = heads.get(preferredBranch)
    return {
      empty: !commit,
      branch: preferredBranch,
      commit,
    }
  }
  const chosenBranch =
    defaultBranch ?? (heads.has('main') ? 'main' : heads.has('master') ? 'master' : [...heads.keys()][0]) ?? 'main'
  const commit = heads.get(chosenBranch)
  return {
    empty: heads.size === 0 || !commit,
    branch: chosenBranch,
    commit,
  }
}

export async function lsRemoteBranchCommit(
  cwd: string,
  url: string,
  branch: string,
): Promise<string | undefined> {
  const { stdout } = await runGitRaw(
    ['ls-remote', url, `refs/heads/${branch}`],
    { cwd, timeoutMs: 20_000 },
  )
  const match = /^([0-9a-f]{40,64})\s+refs\/heads\//u.exec(
    stdout.toString('utf8').trim(),
  )
  return match?.[1]
}

export async function configureRemoteRepo(
  repoRoot: string,
  url: string,
  branch: string,
): Promise<void> {
  await mkdir(repoRoot, { recursive: true, mode: 0o700 })
  if (!(await isGitRepo(repoRoot))) {
    const init = await runGitRaw(['init', '-b', branch], {
      cwd: repoRoot,
      allowFailure: true,
    })
    if (init.code !== 0) {
      await runGit(['init'], { cwd: repoRoot })
      await runGit(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], {
        cwd: repoRoot,
      })
    }
  }
  await runGit(['config', 'core.autocrlf', 'false'], { cwd: repoRoot })
  await runGit(
    ['config', 'core.filemode', process.platform === 'win32' ? 'false' : 'true'],
    { cwd: repoRoot },
  )
  await runGit(['config', 'pull.rebase', 'true'], { cwd: repoRoot })

  const existingOrigin = await runGitRaw(['remote', 'get-url', 'origin'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  if (existingOrigin.code === 0) {
    if (existingOrigin.stdout.toString('utf8').trim() !== url) {
      await runGit(['remote', 'set-url', 'origin', url], { cwd: repoRoot })
    }
  } else {
    await runGit(['remote', 'add', 'origin', url], { cwd: repoRoot })
  }

  await ensureManagedGitFiles(repoRoot)
}

export async function getHeadCommit(repoRoot: string): Promise<string | undefined> {
  if (!(await isGitRepo(repoRoot))) return undefined
  const res = await runGitRaw(['rev-parse', '--verify', 'HEAD'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  return res.code === 0 ? res.stdout.toString('utf8').trim() : undefined
}

export async function getCurrentBranch(repoRoot: string): Promise<string | undefined> {
  if (!(await isGitRepo(repoRoot))) return undefined
  const res = await runGitRaw(['symbolic-ref', '--short', 'HEAD'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  return res.code === 0 ? res.stdout.toString('utf8').trim() : undefined
}

export async function getOriginUrl(repoRoot: string): Promise<string | undefined> {
  if (!(await isGitRepo(repoRoot))) return undefined
  const res = await runGitRaw(['remote', 'get-url', 'origin'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  return res.code === 0 ? res.stdout.toString('utf8').trim() : undefined
}

export async function hasStoreChanges(repoRoot: string): Promise<boolean> {
  if (!(await isGitRepo(repoRoot))) return false
  const hasStore = Boolean(await optional(lstat, join(repoRoot, 'store')))
  const paths = hasStore
    ? ['store', '.gitignore', '.gitattributes']
    : ['.gitignore', '.gitattributes']
  const out = await runGit(
    ['status', '--porcelain', '--untracked-files=all', '--', ...paths],
    { cwd: repoRoot },
  )
  return out.length > 0
}

export async function getAheadBehind(
  repoRoot: string,
  branch: string,
): Promise<{ ahead?: number; behind?: number }> {
  const res = await runGitRaw(
    ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`],
    { cwd: repoRoot, allowFailure: true },
  )
  if (res.code !== 0) return {}
  const [ahead, behind] = res.stdout
    .toString('utf8')
    .trim()
    .split(/\s+/u)
    .map((n) => Number.parseInt(n, 10))
  return Number.isFinite(ahead) && Number.isFinite(behind)
    ? { ahead, behind }
    : {}
}

export async function fetchBranch(
  repoRoot: string,
  branch: string,
): Promise<string | undefined> {
  await runGit(
    ['fetch', '--no-tags', 'origin', `refs/heads/${branch}:refs/remotes/origin/${branch}`],
    {
      cwd: repoRoot,
      timeoutMs: 45_000,
    },
  )
  const res = await runGitRaw(['rev-parse', '--verify', `refs/remotes/origin/${branch}`], {
    cwd: repoRoot,
    allowFailure: true,
  })
  if (res.code === 0) return res.stdout.toString('utf8').trim()
  const fetchHead = await runGitRaw(['rev-parse', '--verify', 'FETCH_HEAD'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  return fetchHead.code === 0 ? fetchHead.stdout.toString('utf8').trim() : undefined
}

export async function pointBranchToCommit(
  repoRoot: string,
  branch: string,
  commit: string,
): Promise<void> {
  await runGit(['update-ref', `refs/heads/${branch}`, commit], { cwd: repoRoot })
  await runGit(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], { cwd: repoRoot })
  await runGit(['reset', '--mixed', commit], { cwd: repoRoot })
}

export async function getMergeBase(
  repoRoot: string,
  refA: string,
  refB: string,
): Promise<string | undefined> {
  const res = await runGitRaw(['merge-base', refA, refB], {
    cwd: repoRoot,
    allowFailure: true,
  })
  return res.code === 0 ? res.stdout.toString('utf8').trim() || undefined : undefined
}

async function authorConfigArgs(repoRoot: string): Promise<string[]> {
  const name = await runGitRaw(['config', '--get', 'user.name'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  const email = await runGitRaw(['config', '--get', 'user.email'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  const args: string[] = []
  if (name.code !== 0 || !name.stdout.toString('utf8').trim()) {
    args.push('-c', 'user.name=AgentWeave')
  }
  if (email.code !== 0 || !email.stdout.toString('utf8').trim()) {
    args.push('-c', 'user.email=agentweave@local')
  }
  return args
}

export async function commitStore(
  repoRoot: string,
  message: string,
): Promise<{ committed: boolean; commit?: string }> {
  await ensureManagedGitFiles(repoRoot)
  const hasStore = Boolean(await optional(lstat, join(repoRoot, 'store')))
  const paths = hasStore
    ? ['store', '.gitignore', '.gitattributes']
    : ['.gitignore', '.gitattributes']
  await runGit(['add', '-A', '--', ...paths], {
    cwd: repoRoot,
  })
  const staged = await runGitRaw(['diff', '--cached', '--quiet'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  if (staged.code === 0) {
    return { committed: false, commit: await getHeadCommit(repoRoot) }
  }
  const authorArgs = await authorConfigArgs(repoRoot)
  await runGit([...authorArgs, 'commit', '-m', message], { cwd: repoRoot })
  return { committed: true, commit: await getHeadCommit(repoRoot) }
}

export async function pushBranch(
  repoRoot: string,
  branch: string,
): Promise<{ ok: boolean; stderr: string }> {
  const res = await runGitRaw(['push', '-u', 'origin', `HEAD:refs/heads/${branch}`], {
    cwd: repoRoot,
    timeoutMs: 45_000,
    allowFailure: true,
  })
  return { ok: res.code === 0, stderr: res.stderr }
}

export async function rebaseOnto(
  repoRoot: string,
  targetRef: string,
): Promise<{ ok: boolean; conflictFiles: string[]; stderr: string }> {
  const authorArgs = await authorConfigArgs(repoRoot)
  const res = await runGitRaw([...authorArgs, 'rebase', targetRef], {
    cwd: repoRoot,
    timeoutMs: 45_000,
    allowFailure: true,
  })
  if (res.code === 0) return { ok: true, conflictFiles: [], stderr: '' }
  const conflictOut = await runGitRaw(
    ['diff', '--name-only', '--diff-filter=U'],
    { cwd: repoRoot, allowFailure: true },
  )
  const conflictFiles = conflictOut.stdout
    .toString('utf8')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
  await runGitRaw(['rebase', '--abort'], { cwd: repoRoot, allowFailure: true })
  return { ok: false, conflictFiles, stderr: res.stderr }
}
