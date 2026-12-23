import {
  encodeJson,
  skillNameFromMarkdown,
  type SkillResource,
} from './shared.js'

export function discoverRemotePiPackages({
  files,
  modes,
  helpers,
}: {
  files: Record<string, string>
  modes: Record<string, number>
  helpers: {
    toText: (base64: string) => string
    subtree: <T>(
      record: Record<string, T> | undefined,
      directory: string,
    ) => Record<string, T>
  }
}): unknown {
  const pkgPaths = Object.keys(files)
    .filter((p) => p === 'package.json' || p.endsWith('/package.json'))
    .sort(
      (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
    )
  const found: Array<Record<string, unknown>> = []
  for (const pkgPath of pkgPaths) {
    const sourcePath =
      pkgPath === 'package.json'
        ? ''
        : pkgPath.slice(0, -'/package.json'.length)
    if (
      found.some(
        (existing) =>
          existing.sourcePath === '' ||
          sourcePath.startsWith(`${String(existing.sourcePath)}/`),
      )
    ) {
      continue
    }
    let pkg: Record<string, unknown>
    try {
      pkg = JSON.parse(helpers.toText(files[pkgPath])) as Record<
        string,
        unknown
      >
    } catch {
      continue
    }
    if (
      !pkg ||
      typeof pkg !== 'object' ||
      !pkg.pi ||
      typeof pkg.pi !== 'object'
    ) {
      continue
    }
    const piSection = pkg.pi as Record<string, unknown>
    const scopedFiles = sourcePath ? helpers.subtree(files, sourcePath) : files
    const scopedModes = sourcePath ? helpers.subtree(modes, sourcePath) : modes
    const id = String(pkg.name || sourcePath.split('/').pop() || 'pi-package')
      .replace(/^@[^/]+\//, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
    const skillDirs = Array.isArray(piSection.skills)
      ? (piSection.skills as unknown[])
      : ['./skills']
    const components: SkillResource[] = []
    const normalizedFiles: Record<string, string> = {
      'plugin.json': encodeJson({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: id,
        version: typeof pkg.version === 'string' ? pkg.version : '1.0.0',
        description: typeof pkg.description === 'string' ? pkg.description : id,
      }),
    }
    const normalizedModes: Record<string, number> = {}
    for (const rawDir of skillDirs) {
      if (typeof rawDir !== 'string') continue
      const dir = rawDir.replace(/^\.\//, '').replace(/\/$/, '')
      const prefix = dir ? `${dir}/` : ''
      for (const path of Object.keys(scopedFiles)) {
        if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md')) continue
        const skillFolder = path.slice(0, -'/SKILL.md'.length)
        const skillId = skillFolder.split('/').pop()
        if (!skillId) continue
        const subFiles = helpers.subtree(scopedFiles, skillFolder)
        const subModes = helpers.subtree(scopedModes, skillFolder)
        components.push({
          kind: 'skill',
          id: skillId,
          name: skillNameFromMarkdown(
            helpers.toText(subFiles['SKILL.md']),
            skillId,
          ),
          files: subFiles,
          ...(Object.keys(subModes).length && { modes: subModes }),
        })
        for (const [rel, data] of Object.entries(subFiles)) {
          normalizedFiles[`skills/${skillId}/${rel}`] = data
        }
        for (const [rel, mode] of Object.entries(subModes)) {
          normalizedModes[`skills/${skillId}/${rel}`] = mode
        }
      }
    }
    if (!components.length) continue
    found.push({
      kind: 'plugin',
      id,
      name: id,
      format: 'portable',
      files: normalizedFiles,
      ...(Object.keys(normalizedModes).length && {
        modes: normalizedModes,
      }),
      components,
      sourcePath,
    })
  }
  if (!found.length) return null
  return found.length === 1 ? found[0] : found
}
