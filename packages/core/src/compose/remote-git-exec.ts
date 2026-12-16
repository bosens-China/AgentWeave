import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'

export const MAX_GIT_OUTPUT_BYTES = 128 * 1024 * 1024
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/iu

const STRIPPED_GIT_ENV_KEYS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
])

export type RemoteGitRefs = {
  head?: string
  branches: Map<string, string>
  tags: Map<string, string>
}

export function runGitCommand(
  args: string[],
  options?: {
    cwd?: string
    input?: string
    limit?: number
    timeoutMs?: number
  },
): Promise<Buffer> {
  const cwd = options?.cwd ?? tmpdir()
  const limit = options?.limit ?? MAX_GIT_OUTPUT_BYTES
  const timeoutMs = options?.timeoutMs ?? 60_000

  return new Promise((resolvePromise, rejectPromise) => {
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (!STRIPPED_GIT_ENV_KEYS.has(key.toUpperCase())) {
        env[key] = value
      }
    }
    env.GIT_TERMINAL_PROMPT = '0'

    const child = spawn('git', args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let size = 0
    let failure: string | undefined

    const timer = setTimeout(() => {
      failure = '远程 Git 请求超时，请检查网络连接后重试'
      child.kill()
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= limit) {
        stdoutChunks.push(chunk)
      } else {
        failure = '远程 Git 资源体积超出安全上限，请通过 dir 指定更小的目录'
        child.kill()
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(options?.input)

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      rejectPromise(
        error.code === 'ENOENT'
          ? new Error('拉取远程 Git 插件源需要在系统 PATH 中安装 Git')
          : error,
      )
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0 || failure) {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim()
        const detail = stderrText ? `（${stderrText.split('\n')[0]}）` : ''
        rejectPromise(
          new Error(
            failure ??
              `无法访问远程 Git 仓库${detail}，请检查仓库地址、权限或网络`,
          ),
        )
        return
      }
      resolvePromise(Buffer.concat(stdoutChunks))
    })
  })
}

export async function listRemoteGitRefs(
  remoteUrl: string,
): Promise<RemoteGitRefs> {
  const output = await runGitCommand(['ls-remote', '--', remoteUrl], {
    limit: 8 * 1024 * 1024,
  })
  let head: string | undefined
  const branches = new Map<string, string>()
  const tags = new Map<string, string>()
  const peeledTags = new Set<string>()

  for (const line of output.toString('utf8').trim().split('\n')) {
    if (!line) continue
    const [sha, ref] = line.split('\t')
    if (!sha || !ref || !COMMIT_SHA_PATTERN.test(sha)) continue
    const commit = sha.toLowerCase()
    if (ref === 'HEAD') {
      head = commit
    } else if (ref.startsWith('refs/heads/')) {
      branches.set(ref.slice('refs/heads/'.length), commit)
    } else if (ref.startsWith('refs/tags/')) {
      const rawTag = ref.slice('refs/tags/'.length)
      if (rawTag.endsWith('^{}')) {
        const cleanTag = rawTag.slice(0, -3)
        tags.set(cleanTag, commit)
        peeledTags.add(cleanTag)
      } else if (!peeledTags.has(rawTag)) {
        tags.set(rawTag, commit)
      }
    }
  }
  return { head, branches, tags }
}
