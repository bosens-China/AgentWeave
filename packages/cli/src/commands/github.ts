import type {
  GithubSourceMode,
  GithubSourceOptions,
} from '@agentweave/protocol'
import { stdin, stdout } from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import type { CliContext } from '../cli-io.js'

function formatRevision(revision: string): string {
  return revision.startsWith('release:')
    ? revision.slice('release:'.length, 32)
    : revision.slice(0, 8)
}

function githubSourceOptions(
  values: CliContext['values'],
): GithubSourceOptions {
  let mode: GithubSourceMode | undefined
  if (values.release) {
    mode = 'release'
  } else if (values.mode !== undefined) {
    if (
      values.mode !== 'auto' &&
      values.mode !== 'git' &&
      values.mode !== 'release'
    ) {
      throw new Error(
        `无效的 --mode 值：${values.mode}（可选：auto、git、release）`,
      )
    }
    mode = values.mode
  }
  const ref = values.ref?.trim() || undefined
  const asset = values.asset?.trim() || undefined
  const subPath = values['sub-path']?.trim() || undefined
  return {
    ...(mode && { mode }),
    ...(ref && { ref }),
    ...(asset && { asset }),
    ...(subPath && { subPath }),
  }
}

export async function handleGithubCommands(
  args: string[],
  ctx: CliContext,
): Promise<boolean> {
  const { values, run, print, question, chooseCandidates } = ctx

  if (args[0] === 'list') {
    const { sources } = await run('overview')
    if (values.json) {
      print(sources)
      return true
    }
    print(
      sources.length
        ? sources.map(({ id, url, revision, keys, sourceMode, ref, asset }) => {
            const modeTag =
              sourceMode === 'release'
                ? `[release${ref ? `:${ref}` : ''}${asset ? `/${asset}` : ''}]`
                : ref
                  ? `[git:${ref}]`
                  : ''
            return `${id}  ${url}${modeTag ? `  ${modeTag}` : ''}  ${formatRevision(revision)}  ${keys.length} 项资源`
          })
        : '还没有添加 GitHub 来源。',
    )
    return true
  }

  if (args[0] === 'preview') {
    const opts = githubSourceOptions(values)
    const preview = await run('preview-github', { url: args[1], ...opts })
    if (values.json) {
      if (values.raw) {
        print(preview)
        return true
      }
      print({
        ...preview,
        candidates: preview.candidates.map((candidate) => {
          const { files: _files, ...restResource } = candidate.resource
          return {
            ...candidate,
            resource: {
              ...restResource,
              ...(restResource.components && {
                components: restResource.components.map(
                  ({ files: _cFiles, ...restComp }) => restComp,
                ),
              }),
            },
          }
        }),
      })
      return true
    }
    const visibleGithubCandidates = values.all
      ? preview.candidates
      : preview.candidates.filter((item) => item.status !== 'same')
    const modeLabel =
      preview.sourceMode === 'release' ? 'GitHub Release' : 'Git 仓库'
    print([
      `来源  ${modeLabel}  版本 ${formatRevision(preview.revision)}`,
      ...preview.warnings.map((warning) => `提示  ${warning}`),
      ...visibleGithubCandidates.map(
        ({ id, status, resource }) =>
          `${id}  ${resource.kind}  ${resource.name}  ${status}`,
      ),
    ])
    return true
  }

  if (args[0] === 'add') {
    const opts = githubSourceOptions(values)
    const explicitIds = args.slice(2)
    const replacements = new Set(values.replace || [])
    if (explicitIds.length || replacements.size) {
      const selections = [...new Set([...explicitIds, ...replacements])].map(
        (id) => ({ id, replace: replacements.has(id) }),
      )
      const result = await run('add-github', {
        url: args[1],
        revision: values.revision,
        selections,
        ...opts,
      })
      print(values.json ? result : `已添加 GitHub 来源 ${result.id}。`)
      return true
    }
    const {
      url,
      revision,
      sourceMode,
      ref,
      asset,
      subPath,
      candidates,
      warnings,
    } = await run('preview-github', { url: args[1], ...opts })
    if (!values.json) {
      for (const warning of warnings)
        console.error(stripVTControlCharacters(`提示  ${warning}`))
    }
    const selections = await chooseCandidates(candidates, 'github')
    if (!selections.length) {
      print(values.json ? { added: false, warnings } : '未添加资源。')
      return true
    }
    const result = await run('add-github', {
      url,
      revision,
      selections,
      ...(sourceMode && { mode: sourceMode }),
      ...(ref && { ref }),
      ...(asset && { asset }),
      ...(subPath && { subPath }),
    })
    print(values.json ? result : `已添加 GitHub 来源 ${result.id}。`)
    return true
  }

  if (args[0] === 'check') {
    const rows = await run('check-github')
    const status = { current: '已是最新', update: '有更新', error: '检查失败' }
    print(
      values.json
        ? rows
        : rows.map(
            ({ id, url, status: state, error }) =>
              `${id}  ${url}  ${error || status[state]}`,
          ),
    )
    return true
  }

  if (args[0] === 'sync') {
    const source = { id: args[1] }
    const preview = await run('preview-github-update', source)
    if (!values.json) {
      print(`版本  ${formatRevision(preview.revision)}`)
      if (preview.changes.length) {
        for (const change of preview.changes)
          print(`${change.action}  ${change.key}`)
      } else {
        print('仅更新来源版本记录')
      }
      if (preview.shared) print(preview.shared.message)
    }
    if (
      preview.shared &&
      !values['replace-shared'] &&
      (!stdin.isTTY || values.json)
    ) {
      if (values.json) {
        print({ conflict: preview.shared, changes: preview.changes })
        return true
      }
      throw new Error('共享来源冲突，请明确传入 --replace-shared。')
    }
    if (!values.yes || (preview.shared && !values['replace-shared'])) {
      if (!stdin.isTTY || !stdout.isTTY || values.json) {
        print(values.json ? preview : '以上为预览，传入 --yes 应用本次更新。')
        return true
      }
      if (
        !/^y(es)?$/i.test(await question('确认应用以上变更到中央仓库？ [y/N] '))
      ) {
        print('已取消。')
        return true
      }
    }
    const result = await run('sync-github', {
      ...source,
      token: preview.token,
      replaceShared: preview.shared?.token,
    })
    if ('conflict' in result) throw new Error('共享来源已变化，请重新预览')
    print(values.json ? result : 'GitHub 资源已同步到中央仓库。')
    return true
  }

  return false
}
