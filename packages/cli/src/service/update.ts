import { readFile } from 'node:fs/promises'
import { errorMessage } from '../errors.js'

const REPO_URL = 'https://github.com/bosens-China/AgentWeave'

function parseSemver(version: string) {
  const cleaned = version.trim().replace(/^v/i, '')
  const [corePart, prePart] = cleaned.split('-', 2)
  const [major = 0, minor = 0, patch = 0] = corePart
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const pre = prePart ? prePart.split('.').filter(Boolean) : []
  return { major, minor, patch, pre }
}

export function compareSemver(a: string, b: string) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i += 1) {
    const ai = pa.pre[i]
    const bi = pb.pre[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) return Number(ai) - Number(bi)
    if (aNum) return -1
    if (bNum) return 1
    return ai < bi ? -1 : 1
  }
  return 0
}

function safeReleaseUrl(candidate?: string): string {
  const fallback = `${REPO_URL}/releases`
  if (!candidate) return fallback
  return candidate.startsWith(`${REPO_URL}/`) ? candidate : fallback
}

export async function readPackageVersion() {
  const pkgUrl = import.meta.url.includes('/dist/')
    ? new URL('../package.json', import.meta.url)
    : new URL('../../package.json', import.meta.url)
  const pkg = JSON.parse(await readFile(pkgUrl, 'utf8'))
  return String(pkg.version)
}

export async function capabilities() {
  return {
    version: await readPackageVersion(),
    apiVersions: [1],
    features: [] as string[],
  }
}

function parseCliReleaseVersion(tag?: string): string | undefined {
  if (!tag) return undefined
  const trimmed = tag.trim()
  const match = /^(?:cli-v|v)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/i.exec(
    trimmed,
  )
  return match?.[1]
}

export async function checkUpdate() {
  const currentVersion = await readPackageVersion()
  const errors: string[] = []
  try {
    const npm = await fetch(
      'https://registry.npmjs.org/@agentweave%2Fcli/latest',
      { signal: AbortSignal.timeout(5000) },
    )
    if (npm.ok) {
      const meta = (await npm.json()) as { version?: string }
      const latestVersion = meta.version?.trim()
      if (latestVersion) {
        return {
          currentVersion,
          latestVersion,
          hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
          releaseUrl: `${REPO_URL}/releases`,
        }
      }
    } else {
      errors.push(`npm (${npm.status})`)
    }
  } catch (error) {
    errors.push(`npm: ${errorMessage(error)}`)
  }

  try {
    const gh = await fetch(
      'https://api.github.com/repos/bosens-China/AgentWeave/releases?per_page=20',
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `AgentWeave/${currentVersion}`,
        },
        signal: AbortSignal.timeout(5000),
      },
    )
    if (gh.ok) {
      const releases = (await gh.json()) as Array<{
        tag_name?: string
        html_url?: string
        draft?: boolean
        prerelease?: boolean
      }>
      const release = releases.find(
        (item) =>
          !item.draft &&
          !item.prerelease &&
          parseCliReleaseVersion(item.tag_name),
      )
      const latestVersion = parseCliReleaseVersion(release?.tag_name)
      if (latestVersion) {
        return {
          currentVersion,
          latestVersion,
          hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
          releaseUrl: safeReleaseUrl(release?.html_url),
        }
      }
    } else {
      errors.push(`GitHub (${gh.status})`)
    }
  } catch (error) {
    errors.push(`GitHub: ${errorMessage(error)}`)
  }

  return {
    currentVersion,
    hasUpdate: false,
    releaseUrl: `${REPO_URL}/releases`,
    error: errors.length
      ? `无法获取最新版本信息（${errors.join('；')}）`
      : '无法获取最新版本信息，请检查网络后重试。',
  }
}
