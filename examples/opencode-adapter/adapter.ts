import { ADAPTER_API_VERSION, defineAdapter } from '@agentweave/core'

export default defineAdapter({
  apiVersion: ADAPTER_API_VERSION,
  id: 'opencode',
  name: 'OpenCode',
  root: '~/.config/opencode',
  usesSharedSkills: true,
  skills: '~/.config/opencode/skills',
  flatSkills: true,
  instructions: '~/.config/opencode/AGENTS.md',
  mcp: {
    path: '~/.config/opencode/opencode.json',
    key: 'mcp',
    format: 'jsonc',
    variant: 'opencode',
  },
  pluginSupport: 'none',
  detectCommands: ['opencode'],
})
