import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tree } from '../adapters/types.js'
import { runGitRaw } from './git-client.js'

const MANAGED_GITIGNORE = `# Managed by AgentWeave remote sync — track only portable store/ assets
*
!.gitignore
!.gitattributes
!store/
!store/**
`

const MANAGED_GITATTRIBUTES = `# Managed by AgentWeave remote sync — keep LF across Windows and macOS/Linux
* text=auto eol=lf
*.png binary
*.jpg binary
*.jpeg binary
*.webp binary
*.ico binary
*.pdf binary
*.zip binary
*.gz binary
*.tar binary
`

export async function ensureManagedGitFiles(repoRoot: string): Promise<void> {
  await mkdir(repoRoot, { recursive: true, mode: 0o700 })
  await writeFile(join(repoRoot, '.gitignore'), MANAGED_GITIGNORE, 'utf8')
  await writeFile(join(repoRoot, '.gitattributes'), MANAGED_GITATTRIBUTES, 'utf8')
}

export async function readCommitStoreTree(
  repoRoot: string,
  ref: string,
): Promise<Tree> {
  const listRes = await runGitRaw(['ls-tree', '-r', '-z', ref, '--', 'store'], {
    cwd: repoRoot,
    allowFailure: true,
  })
  if (listRes.code !== 0) {
    throw new Error(
      `无法读取提交 ${ref} 的中央仓库快照：${listRes.stderr || `git ls-tree 退出码 ${listRes.code}`}`,
    )
  }
  const files: Tree['files'] = Object.create(null)
  const modes: NonNullable<Tree['modes']> = Object.create(null)
  if (listRes.stdout.length === 0) {
    return { files }
  }

  const entries: Array<{ relPath: string; sha: string; executable: boolean }> = []
  for (const rawEntry of listRes.stdout.toString('utf8').split('\0')) {
    if (!rawEntry) continue
    const tabIdx = rawEntry.indexOf('\t')
    if (tabIdx <= 0) continue
    const header = rawEntry.slice(0, tabIdx)
    const fullPath = rawEntry.slice(tabIdx + 1)
    if (!fullPath.startsWith('store/')) continue
    const [mode, type, sha] = header.split(' ')
    if (type !== 'blob' || !sha) continue
    if (mode === '120000') {
      throw new Error(`远端提交 ${ref} 的中央仓库包含不支持的符号链接：${fullPath}`)
    }
    if (mode !== '100644' && mode !== '100755') continue
    entries.push({
      relPath: fullPath.slice('store/'.length),
      sha,
      executable: mode === '100755',
    })
  }
  if (!entries.length) return { files }

  const batchInput = `${entries.map((e) => e.sha).join('\n')}\n`
  const { stdout } = await runGitRaw(['cat-file', '--batch'], {
    cwd: repoRoot,
    input: batchInput,
    timeoutMs: 45_000,
  })

  let offset = 0
  for (const entry of entries) {
    const nl = stdout.indexOf(0x0a, offset)
    if (nl < 0) break
    const header = stdout.subarray(offset, nl).toString('utf8')
    offset = nl + 1
    if (header.endsWith(' missing')) continue
    const size = Number.parseInt(header.split(' ').at(-1) ?? '', 10)
    if (!Number.isFinite(size) || size < 0) break
    const content = stdout.subarray(offset, offset + size)
    offset += size + 1
    files[entry.relPath] = content.toString('base64')
    if (entry.executable) modes[entry.relPath] = 0o755
  }

  return Object.keys(modes).length ? { files, modes } : { files }
}
