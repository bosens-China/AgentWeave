import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'packages/cli/src/**/test/*.test.ts',
      'apps/web/src/**/test/*.test.tsx',
    ],
  },
})
