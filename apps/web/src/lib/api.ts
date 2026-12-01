import type {
  Api,
  ApiAction,
  Resource,
  SocketRequest,
  SocketResponse,
} from '@agentweave/protocol'

let socket: WebSocket | undefined
let reconnect: ReturnType<typeof setTimeout> | undefined
let attempted = false
const listeners = new Set<() => void>()
const pending = new Map<
  string,
  {
    socket: WebSocket
    resolve: (value: unknown) => void
    reject: (error: Error) => void
  }
>()

function notifyChange() {
  for (const notify of listeners) notify()
}
function connect() {
  if (socket && socket.readyState <= WebSocket.OPEN) return socket
  clearTimeout(reconnect)
  const url = new URL('/ws', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const ws = new WebSocket(url)
  socket = ws
  if (attempted) ws.onopen = notifyChange
  attempted = true
  ws.onmessage = ({ data }) => {
    let message: SocketResponse
    try {
      message = JSON.parse(data)
    } catch {
      ws.close(1002, 'Invalid response')
      return
    }
    if ('event' in message) {
      if (message.event === 'workspace-changed') notifyChange()
      return
    }
    const request = pending.get(message.id)
    if (!request) return
    if ('error' in message) request.reject(new Error(message.error))
    else request.resolve(message.result)
  }
  ws.onclose = () => {
    if (socket === ws) socket = undefined
    for (const request of pending.values()) {
      if (request.socket !== ws) continue
      request.reject(new Error('与本机服务的连接已断开，请重新检查操作结果。'))
    }
    if (listeners.size && !socket) reconnect = setTimeout(connect, 1000)
  }
  return ws
}

let sequence = 0

export function onWorkspaceChange(listener: () => void) {
  listeners.add(listener)
  connect()
  return () => {
    listeners.delete(listener)
    if (!listeners.size) clearTimeout(reconnect)
  }
}

export function request<A extends ApiAction>(
  action: A,
  payload?: Api[A]['request'],
  signal?: AbortSignal,
): Promise<Api[A]['response']> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const ws = connect()
    const id = String(++sequence)
    const finish = () => {
      pending.delete(id)
      signal?.removeEventListener('abort', abort)
      ws.removeEventListener('open', send)
    }
    function abort() {
      finish()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    function send() {
      try {
        ws.send(
          JSON.stringify({
            id,
            action,
            payload: payload ?? {},
          } satisfies SocketRequest),
        )
      } catch (error) {
        finish()
        reject(error)
      }
    }
    pending.set(id, {
      socket: ws,
      resolve: (value) => {
        finish()
        resolve(value as Api[A]['response'])
      },
      reject: (error) => {
        finish()
        reject(error)
      },
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (ws.readyState === WebSocket.OPEN) send()
    else ws.addEventListener('open', send, { once: true })
  })
}

export const resourceKey = ({ kind, id }: Pick<Resource, 'kind' | 'id'>) =>
  `${kind}:${id}`

export function decodeFile(value: string) {
  try {
    const bytes = Uint8Array.from(atob(value), (character) =>
      character.charCodeAt(0),
    )
    if (bytes.includes(0)) return null
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

export function encodeFile(value: string) {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function sourceLabel(source: { url: string }) {
  return source.url
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^https?:\/\//i, '')
    .replace(/\.git$/i, '')
}
