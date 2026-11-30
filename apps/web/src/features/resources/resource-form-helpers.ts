import type {
  McpTransport,
  NewResource,
  Resource,
  ResourceKind,
} from '@agentweave/protocol'

export type ResourceFields = {
  name: string
  tags?: string[]
  text: string
  description: string
  transport: McpTransport
  command: string
  url: string
  args?: string
  env?: string
  headers?: string
}

export function fileEntries(resource: Resource | null) {
  return Object.entries(resource?.files ?? {}).sort(([first], [second]) => {
    if (first === 'SKILL.md') return -1
    if (second === 'SKILL.md') return 1
    return first.localeCompare(second)
  })
}

export function parseConfig(text: string): Record<string, unknown> {
  const config: unknown = JSON.parse(text)
  if (!config || Array.isArray(config) || typeof config !== 'object')
    throw new Error('MCP 配置应为 JSON 对象。')
  return config as Record<string, unknown>
}

export function stringFields(text?: string) {
  if (!text?.trim()) return undefined
  const config = parseConfig(text)
  if (Object.values(config).some((value) => typeof value !== 'string'))
    throw new Error('请填写字符串键值对。')
  return config as Record<string, string>
}

export function newResourceInput(
  kind: ResourceKind,
  fields: ResourceFields,
): NewResource {
  const {
    name,
    tags,
    description,
    text,
    transport,
    command,
    url,
    args,
    env,
    headers,
  } = fields
  const base = { id: name.trim(), tags }
  if (kind === 'skill') return { ...base, kind, description, text }
  if (kind === 'instructions') return { ...base, kind, text }
  if (kind !== 'mcp') throw new Error('请选择可新建的资源类型。')
  return transport === 'stdio'
    ? {
        ...base,
        kind,
        transport,
        command,
        args: args ? args.replace(/\r?\n$/, '').split(/\r?\n/) : undefined,
        env: stringFields(env),
      }
    : { ...base, kind, transport, url, headers: stringFields(headers) }
}
