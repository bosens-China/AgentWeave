export const MCP_PROTOCOL_BASELINE = '2026-07-28'

export type McpTransport = 'stdio' | 'streamable-http' | 'sse'

/**
 * Neutral AgentWeave standard MCP server definition shared by Core plugin
 * sources (`mcp.json`) and the central repository.
 */
export type StandardMcpServer = {
  command?: string
  args?: string[]
  env?: Record<string, string>
  envVars?: string[]
  url?: string
  headers?: Record<string, string>
  envHeaders?: Record<string, string>
  bearerTokenEnvVar?: string
  type?: McpTransport
  enabled?: boolean
  variables?: unknown
  options?: Record<string, Record<string, unknown>>
}

export type StandardMcpDocument = {
  $schema?: string
  mcpServers: Record<string, StandardMcpServer>
}
