import { defineConfig } from '@agentweave/core'

export default defineConfig({
  outDir: 'dist/plugin',
  targets: ['codex', 'claude', 'cursor', 'antigravity', 'pi'],
  copy: ['LICENSE', { from: 'apps/web/public/favicon.svg', to: 'logo.svg' }],
  exclude: ['version.txt', 'CHANGELOG.md'],
})
