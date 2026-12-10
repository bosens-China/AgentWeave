import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import process from 'node:process'
import console from 'node:console'

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

const rawArgs = process.argv.slice(2)
const positional = []
let tagsFile = null
let dispatch = false
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i]
  if (arg === '--dispatch') {
    dispatch = true
  } else if (arg === '--tags') {
    tagsFile = rawArgs[++i] ?? null
  } else {
    positional.push(arg)
  }
}

const [
  sha,
  pullsFile,
  configFile,
  manifestFile,
  rootDir = '.',
  prevManifestFile,
] = positional
const pulls = JSON.parse(readFileSync(pullsFile, 'utf8'))
const config = JSON.parse(readFileSync(configFile, 'utf8'))
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
const prevManifest = prevManifestFile
  ? JSON.parse(readFileSync(prevManifestFile, 'utf8'))
  : null
const existingTags = tagsFile
  ? new Set(
      readFileSync(tagsFile, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    )
  : null

const isReleaseHead = (ref) =>
  ref === 'release-please--branches--main' ||
  (typeof ref === 'string' &&
    ref.startsWith('release-please--branches--main--'))

const configuredPackages = Object.entries(config.packages ?? {}).map(
  ([releasePath, entry]) => {
    // The CLI tracks the repo root because it ships code from multiple workspaces.
    const pkgPath = releasePath === '.' ? 'packages/cli' : releasePath
    const pkgJson = JSON.parse(
      readFileSync(join(rootDir, pkgPath, 'package.json'), 'utf8'),
    )
    const component =
      typeof entry?.component === 'string' && entry.component
        ? entry.component
        : basename(pkgPath)
    const manifestVersion = manifest[releasePath]
    if (
      typeof pkgJson.version !== 'string' ||
      !SEMVER_RE.test(pkgJson.version) ||
      pkgJson.version !== manifestVersion
    ) {
      throw new Error(`包 ${pkgPath} 的 package.json 与 manifest 版本不一致`)
    }
    return {
      releasePath,
      path: pkgPath,
      name: pkgJson.name,
      component,
      version: pkgJson.version,
      tag: `${component}-v${pkgJson.version}`,
    }
  },
)

const toOutput = ({ releasePath: _releasePath, ...pkg }) => pkg

if (dispatch) {
  if (!existingTags) {
    throw new Error('--dispatch 模式必须提供 --tags 文件')
  }
  const untagged = configuredPackages
    .filter((pkg) => !existingTags.has(pkg.tag))
    .map(toOutput)
  if (untagged.length === 0) {
    console.log('release=false')
    process.exit(0)
  }
  const pendingPr = pulls.find(
    (pr) =>
      pr.merged_at &&
      pr.base?.ref === 'main' &&
      isReleaseHead(pr.head?.ref) &&
      pr.labels?.some((label) => label.name === 'autorelease: pending'),
  )
  console.log(
    [
      'release=true',
      `pr=${pendingPr ? pendingPr.number : ''}`,
      `packages=${JSON.stringify(untagged)}`,
    ].join('\n'),
  )
  process.exit(0)
}

const candidates = pulls.filter(
  (pr) =>
    pr.merged_at &&
    pr.merge_commit_sha === sha &&
    pr.base?.ref === 'main' &&
    isReleaseHead(pr.head?.ref) &&
    pr.labels?.some((label) => label.name === 'autorelease: pending'),
)

if (candidates.length > 1) throw new Error('多个发布 PR 指向同一提交')

if (candidates.length === 0) {
  console.log('release=false')
  process.exit(0)
}

const pr = candidates[0]
const titleMatch =
  /^chore\(main\): release ([a-z0-9-]+) (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(
    pr.title ?? '',
  )

let selected
if (titleMatch) {
  const [, titleComponent, titleVersion] = titleMatch
  const target = configuredPackages.find(
    (pkg) => pkg.component === titleComponent,
  )
  if (!target) {
    throw new Error(`发布 PR 指向未配置的组件：${titleComponent}`)
  }
  if (target.version !== titleVersion) {
    throw new Error(
      `发布 PR 版本（${titleVersion}）与包 ${target.path} 版本（${target.version}）不一致`,
    )
  }
  selected = [toOutput(target)]
} else if (prevManifest && typeof prevManifest === 'object') {
  selected = configuredPackages
    .filter(
      (pkg) =>
        prevManifest[pkg.releasePath] !== pkg.version ||
        (existingTags !== null && !existingTags.has(pkg.tag)),
    )
    .map(toOutput)
  if (selected.length === 0) {
    throw new Error('合并的发布 PR 未变更任何已配置包的版本')
  }
} else {
  throw new Error(`无法识别的发布 PR 标题：${pr.title ?? ''}`)
}

console.log(
  [
    'release=true',
    `pr=${pr.number}`,
    `packages=${JSON.stringify(selected)}`,
  ].join('\n'),
)
