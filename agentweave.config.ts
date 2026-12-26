import { defineConfig } from '@agentweave/core'

export default defineConfig({
  outDir: 'dist/plugin',
  targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
  copy: ['LICENSE'],
  exclude: ['version.txt', 'CHANGELOG.md'],
})
