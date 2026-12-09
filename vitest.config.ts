import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'packages/core/src/**/test/**/*.test.ts',
      'packages/installer/src/**/test/**/*.test.ts',
      'packages/cli/src/**/test/**/*.test.ts',
      'apps/web/src/**/test/**/*.test.tsx',
    ],
  },
})
