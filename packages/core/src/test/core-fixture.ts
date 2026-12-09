import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { encodeBase64, encodeJson, type CoreTree } from '../index.js'

const tempDirs: string[] = []

export async function makeTempDir(prefix = 'agentweave-core-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

export function buildSampleSourceTree(): CoreTree {
  return {
    files: {
      'plugin.json': encodeJson({
        name: 'team-kit',
        version: '1.2.0',
        description: 'Cross-platform engineering kit',
        displayName: 'Team Kit',
        category: 'Productivity',
        license: 'MIT',
        keywords: ['workflow', 'engineering'],
        author: { name: 'yliu' },
        homepage: 'https://example.com/team-kit',
        logo: './assets/logo.svg',
        suggestedPrompts: ['Review this PR'],
        unknownCustomField: 'should-be-filtered-on-antigravity',
      }),
      'skills/deploy/SKILL.md': encodeBase64(
        '---\nname: deploy\ndescription: Deploy safely\n---\n\nRun ./scripts/deploy.sh\n',
      ),
      'skills/deploy/scripts/deploy.sh': encodeBase64('#!/bin/sh\necho ok\n'),
      'mcp.json': encodeJson({
        mcpServers: {
          docs: {
            url: 'https://mcp.example.com/docs',
          },
          localTool: {
            command: 'node',
            args: ['${PLUGIN_ROOT}/scripts/server.mjs'],
          },
        },
      }),
      'agents/reviewer.md': encodeBase64(
        '---\nname: reviewer\ndescription: Reviews code\n---\n\nBe thorough.\n',
      ),
      'rules/style.md': encodeBase64(
        '---\ndescription: Code style\n---\n\nAlways write strict TypeScript.\n',
      ),
      '.claude/hooks/hooks.json': encodeJson({
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [] }] },
      }),
      '.codex/hooks/hooks.json': encodeJson({
        hooks: { SessionStart: [] },
      }),
      '.codex/.app.json': encodeJson({ app: 'codex-only' }),
      '.cursor/rules/ts-only.mdc': encodeBase64(
        '---\ndescription: TS files\nglobs: "**/*.ts"\nalwaysApply: false\n---\n\nPrefer const.\n',
      ),
      '.antigravity/hooks.json': encodeJson({ hooks: [] }),
      '.antigravity/assets/logo.svg': encodeBase64('<svg/>'),
    },
    modes: {
      'skills/deploy/scripts/deploy.sh': 0o755,
    },
  }
}
