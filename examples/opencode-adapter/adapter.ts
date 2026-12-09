import { defineAdapter } from '@agentweave/core'

export default defineAdapter({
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
