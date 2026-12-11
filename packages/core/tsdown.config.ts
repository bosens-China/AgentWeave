import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    bin: 'src/bin.ts',
  },
  format: 'esm',
  platform: 'node',
  target: 'node22.13',
  fixedExtension: true,
  clean: true,
  deps: {
    alwaysBundle: [
      '@agentweave/protocol',
      '@agentweave/protocol/node',
      '@agentweave/adapters',
    ],
  },
  dts: {
    resolve: [
      '@agentweave/protocol',
      '@agentweave/protocol/node',
      '@agentweave/adapters',
    ],
    tsc: { eager: true },
  },
})
