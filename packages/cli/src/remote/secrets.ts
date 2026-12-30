import { object } from '../adapters/files.js'
import type { Tree } from '../adapters/types.js'
import type { SecretFinding } from './types.js'

const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|secret|token|password|passwd|auth(?:orization)?|credential|private[_-]?key|cookie)/iu

const PLACEHOLDER_RE =
  /^\$\{[^}]+\}$|^(?:your[_-]?(?:token|key|secret|api[_-]?key|password)|replace[_-]?me|changeme|example(?:[_-]?token|[_-]?key)?|placeholder|dummy|xxx+|todo|<[^>]+>)$/iu

const KNOWN_SECRET_PATTERNS: Array<{ reason: string; pattern: RegExp }> = [
  {
    reason: '检测到疑似 OpenAI / API 密钥（sk-）',
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/u,
  },
  {
    reason: '检测到疑似 GitHub Token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/u,
  },
  {
    reason: '检测到疑似 AWS Access Key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/u,
  },
  {
    reason: '检测到疑似 Slack Token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/u,
  },
  {
    reason: '检测到私钥内容（PRIVATE KEY）',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/u,
  },
]

function maskSecret(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= 8) return '****'
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
}

function isPlaceholderValue(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length < 8) return true
  if (/^\$\{[^}]+\}$/u.test(trimmed)) return true
  if (/^Bearer\s+\$\{[^}]+\}$/iu.test(trimmed)) return true
  return PLACEHOLDER_RE.test(trimmed)
}

function decodeUtf8(base64: string): string | null {
  const buf = Buffer.from(base64, 'base64')
  if (buf.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return null
  }
}

function scanMcpRecord(
  path: string,
  serverId: string,
  rawServer: unknown,
  findings: SecretFinding[],
) {
  if (!object(rawServer)) return
  for (const section of ['env', 'headers'] as const) {
    const map = rawServer[section]
    if (!object(map)) continue
    for (const [key, rawValue] of Object.entries(map)) {
      if (typeof rawValue !== 'string') continue
      const trimmed = rawValue.trim()
      if (!trimmed || isPlaceholderValue(trimmed)) continue
      const bearer = /^Bearer\s+(.+)$/iu.exec(trimmed)
      if (bearer && !isPlaceholderValue(bearer[1])) {
        findings.push({
          path,
          location: `${serverId}.${section}.${key}`,
          reason: `明文 Bearer 凭据，建议改为 Bearer \${${key.toUpperCase().replace(/[^A-Z0-9]+/gu, '_')}}`,
          preview: maskSecret(bearer[1]),
        })
        continue
      }
      if (SENSITIVE_KEY_RE.test(key)) {
        findings.push({
          path,
          location: `${serverId}.${section}.${key}`,
          reason: `疑似明文密钥，建议改为环境变量占位符 \${${key}}`,
          preview: maskSecret(trimmed),
        })
      }
    }
  }
}

function scanMcpDocument(path: string, text: string, pushFinding: (f: SecretFinding) => void) {
  try {
    const parsed = JSON.parse(text.replace(/^\uFEFF/u, '')) as unknown
    if (!object(parsed)) return
    const servers = object(parsed.mcpServers) ? parsed.mcpServers : parsed
    for (const [serverId, server] of Object.entries(servers)) {
      const local: SecretFinding[] = []
      scanMcpRecord(path, serverId, server, local)
      local.forEach(pushFinding)
    }
  } catch {
    // Malformed JSON is handled by workspace validation.
  }
}

export function scanTreeForSecrets(tree: Tree): SecretFinding[] {
  const findings: SecretFinding[] = []
  const seen = new Set<string>()
  const pushFinding = (finding: SecretFinding) => {
    const sig = `${finding.path}|${finding.location}|${finding.reason}`
    if (seen.has(sig)) return
    seen.add(sig)
    findings.push(finding)
  }

  for (const [path, encoded] of Object.entries(tree.files)) {
    if (path === '.agentweave-index.json') continue
    const text = decodeUtf8(encoded)
    if (!text) continue

    if (
      path === 'mcp.json' ||
      /^plugins\/[^/]+\/(?:\.?mcp\.json)$/u.test(path)
    ) {
      scanMcpDocument(path, text, pushFinding)
    } else if (/^mcp\/[^/]+\.json$/u.test(path)) {
      try {
        const parsed = JSON.parse(text.replace(/^\uFEFF/u, '')) as unknown
        const serverId = path.slice(4, -5)
        const local: SecretFinding[] = []
        scanMcpRecord(path, serverId, parsed, local)
        local.forEach(pushFinding)
      } catch {
        // Ignore malformed JSON here.
      }
    }

    const lines = text.split(/\r?\n/u)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      for (const { reason, pattern } of KNOWN_SECRET_PATTERNS) {
        const match = pattern.exec(line)
        if (!match) continue
        pushFinding({
          path,
          location: `line ${i + 1}`,
          reason,
          preview: maskSecret(match[0]),
        })
      }
    }
  }

  return findings
}
