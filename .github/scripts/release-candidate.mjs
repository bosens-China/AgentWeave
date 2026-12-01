import { readFileSync } from 'node:fs'
import process from 'node:process'
import console from 'node:console'

const [sha, pullsFile, packageFile, manifestFile] = process.argv.slice(2)
const pulls = JSON.parse(readFileSync(pullsFile, 'utf8'))
const packageVersion = JSON.parse(readFileSync(packageFile, 'utf8')).version
const manifestVersion = JSON.parse(readFileSync(manifestFile, 'utf8'))['.']
const candidates = pulls.filter(
  (pr) =>
    pr.merged_at &&
    pr.merge_commit_sha === sha &&
    pr.base?.ref === 'main' &&
    pr.head?.ref === 'release-please--branches--main' &&
    pr.labels?.some((label) => label.name === 'autorelease: pending'),
)
if (candidates.length > 1) throw new Error('多个发布 PR 指向同一提交')
if (candidates.length === 0) {
  console.log('release=false')
} else {
  if (
    typeof packageVersion !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(packageVersion) ||
    packageVersion !== manifestVersion ||
    candidates[0].title !== `chore(main): release ${packageVersion}`
  )
    throw new Error('发布 PR 标题与版本文件不一致')
  console.log(
    `release=true\nversion=${packageVersion}\npr=${candidates[0].number}`,
  )
}
