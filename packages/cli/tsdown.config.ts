import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    cli: 'src/cli.ts',
    // Provides the bundled Core SDK to adapters loaded from outside node_modules.
    index: '../core/src/index.ts',
  },
  format: 'esm',
  platform: 'node',
  target: 'node22.13',
  fixedExtension: true,
  clean: ['dist/*.mjs'],
  deps: {
    alwaysBundle: [
      '@agentweave/core',
      '@agentweave/adapters',
      '@agentweave/protocol',
      '@agentweave/protocol/node',
    ],
  },
  dts: false,
})
