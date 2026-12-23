import { describe, expect, test } from 'vitest'
import { compareVersions, type Resource } from '@agentweave/protocol'
import { matchBuiltinMcpRule } from '../adapters/builtin/builtin-rules.js'
import { matchesBuiltinMcp } from '../adapters/builtin/codex-builtin-mcp.js'
import { filterProtectedResources } from '../adapters/sync/sync-selection.js'
import { compared } from '../central/resource.js'

describe('内置规则表与智能版本对比', () => {
  test('识别 Codex 内置 node_repl MCP（含跨平台残留），不误伤普通同名 MCP', () => {
    const codexNodeRepl: Resource = {
      kind: 'mcp',
      id: 'node_repl',
      name: 'node_repl',
      config: {
        command:
          '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
      },
    }
    const userNodeRepl: Resource = {
      kind: 'mcp',
      id: 'node_repl',
      name: 'node_repl',
      config: {
        command: 'npx',
        args: ['my-custom-node-repl'],
      },
    }

    expect(
      matchBuiltinMcpRule(codexNodeRepl, {
        targetId: 'codex',
        builtinPlugins: new Set(),
      })?.id,
    ).toBe('codex-node-repl')
    expect(
      matchBuiltinMcpRule(codexNodeRepl, {
        targetId: 'cursor',
        builtinPlugins: new Set(),
      })?.id,
    ).toBe('codex-node-repl')
    expect(
      matchBuiltinMcpRule(userNodeRepl, {
        targetId: 'codex',
        builtinPlugins: new Set(),
      }),
    ).toBeUndefined()

    const codexComputerUse: Resource = {
      kind: 'mcp',
      id: 'computer-use',
      name: 'computer-use',
      config: {
        command:
          './Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient',
        args: ['mcp'],
      },
    }
    expect(
      matchBuiltinMcpRule(codexComputerUse, {
        targetId: 'pi',
        builtinPlugins: new Set(),
      })?.id,
    ).toBe('codex-computer-use')
    expect(
      matchBuiltinMcpRule(codexComputerUse, {
        targetId: 'codex',
        builtinPlugins: new Set(),
      }),
    ).toBeUndefined()
    expect(matchesBuiltinMcp(codexComputerUse, [])).toBe(true)
    expect(matchesBuiltinMcp(codexComputerUse, [], 'pi')).toBe(true)
    expect(matchesBuiltinMcp(codexComputerUse, [], 'codex')).toBe(false)

    // Central repository filtering must consistently exclude ignoreAcrossPlatforms rules on all targets including codex
    const filteredForCodex = filterProtectedResources(
      [codexComputerUse],
      [],
      'codex',
    )
    expect(filteredForCodex.resources).toEqual([])
    expect(filteredForCodex.protectedKeys.has('mcp:computer-use')).toBe(true)
  })

  test('compareVersions 正确比较语义化版本与日期型版本号', () => {
    expect(compareVersions('1.10.0', '1.2.0')).toBe(1)
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('26.1120.41243', '26.1123.101703')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBe(1)
    expect(compareVersions(undefined, '1.0.0')).toBeNull()
  })

  test('compared() 对与仓库冲突的资源产出智能版本对比（含 MCP env 版本号）', () => {
    const localMcp: Resource = {
      kind: 'mcp',
      id: 'demo-mcp',
      name: 'demo-mcp',
      config: {
        command: 'node',
        env: { APP_VERSION: '26.1120.41243' },
      },
    }
    const repoMcp: Resource = {
      kind: 'mcp',
      id: 'demo-mcp',
      name: 'demo-mcp',
      config: {
        command: 'node',
        env: { APP_VERSION: '26.1123.101703' },
      },
    }

    const { candidates } = compared(
      [{ id: 'c1', targetId: 'cursor', resource: localMcp }],
      [repoMcp],
    )
    expect(candidates[0].conflictWithRepository).toBe(true)
    expect(candidates[0].repositoryComparison).toMatchObject({
      versionRelation: 'repo-newer',
      envVersionDifferences: [
        {
          key: 'APP_VERSION',
          local: '26.1120.41243',
          repository: '26.1123.101703',
        },
      ],
    })
  })
})
