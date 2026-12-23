import type { HttpBindings } from '@hono/node-server'
import { WebSocketServer, WebSocket } from 'ws'
import type {
  OperationProgressReporter,
  SocketResponse,
} from '@agentweave/protocol'
import { object } from './adapters/files.js'
import { errorMessage, errorCode } from './errors.js'
import { once } from 'node:events'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { RequestError } from './service/index.js'

type ServerEnv = { Bindings: HttpBindings }

const hostname = '127.0.0.1'
const devUiUrl = `http://${hostname}:5173`
const maxBodyBytes = 32 * 1024 * 1024
const maxSaveBodyBytes = 128 * 1024 * 1024
const defaultUiRoot = fileURLToPath(new URL('../dist/ui', import.meta.url))
const uiExtensions = new Set(['.html', '.js', '.css', '.svg', '.png', '.woff2'])
const spaRoutes = new Set([
  '/',
  '/local',
  '/plugins',
  '/resources',
  '/instructions',
  '/instructions-inspect',
  '/agents',
  '/github',
  '/settings',
])
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; '),
}

function localHosts(port: number | undefined) {
  return [`${hostname}:${port}`, `localhost:${port}`]
}

export async function startServer(
  service: {
    run: (
      action: string,
      body: unknown,
      options?: { onProgress?: OperationProgressReporter },
    ) => Promise<unknown>
    watchChanges: (changed: () => void) => Promise<() => void>
  },
  { port = 10107, dev = false, uiRoot = defaultUiRoot } = {},
) {
  const app = new Hono<ServerEnv>()

  app.onError((error, c) => {
    c.header('Cache-Control', 'no-store')
    if (error instanceof RequestError)
      return c.json({ error: error.message }, error.status)
    return c.json({ error: error.message }, 400)
  })

  app.use('*', (c, next) => {
    for (const [name, value] of Object.entries(securityHeaders))
      c.header(name, value)
    const hosts = localHosts(c.env.incoming.socket.localPort)
    if (!hosts.includes(c.req.header('host') ?? ''))
      throw new RequestError('只接受本机请求。', 403)
    const connections = hosts.map((host) => 'ws://' + host).join(' ')
    c.header(
      'Content-Security-Policy',
      securityHeaders['Content-Security-Policy'] +
        "; connect-src 'self' " +
        connections,
    )
    return next()
  })

  const serveUi = dev ? undefined : serveStatic({ root: uiRoot })
  const serveIndex = dev
    ? undefined
    : serveStatic({ root: uiRoot, path: 'index.html' })
  app.get('*', async (c) => {
    const pathname = c.req.path.replace(/\/+$/, '') || '/'
    const isSpa = spaRoutes.has(pathname)
    if (dev && isSpa) {
      const { search } = new URL(c.req.url)
      return c.redirect(`${devUiUrl}${pathname}${search}`)
    }
    if (!serveUi || (!isSpa && !uiExtensions.has(extname(pathname))))
      throw new RequestError('页面不存在。', 404)
    c.header(
      'Cache-Control',
      pathname.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    )
    const handler = isSpa ? serveIndex! : serveUi
    const response = await handler(c, async () => {
      if (isSpa)
        throw new RequestError(
          '未找到 UI 构建产物，请先运行 npm run build。',
          503,
        )
      throw new RequestError('文件不存在。', 404)
    })
    return response ?? c.res
  })
  app.all('*', () => {
    throw new RequestError('请求方法不受支持。', 405)
  })

  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: maxSaveBodyBytes,
    perMessageDeflate: false,
  })
  const stopWatching = await service.watchChanges(() => {
    for (const ws of sockets.clients) send(ws, { event: 'workspace-changed' })
  })
  function send(ws: WebSocket, message: SocketResponse) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
  }
  const server = serve({
    fetch: app.fetch,
    port,
    hostname,
    overrideGlobalObjects: false,
  })
  server.on('upgrade', (request, socket, head) => {
    const hosts = localHosts(request.socket.localPort)
    const origins = hosts.map((host) => 'http://' + host)
    if (dev) origins.push(devUiUrl, 'http://localhost:5173')
    if (
      request.url !== '/ws' ||
      !hosts.includes(request.headers.host ?? '') ||
      !origins.includes(request.headers.origin ?? '') ||
      request.headers['sec-fetch-site'] === 'cross-site'
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => ws.terminate())
      ws.on('message', async (data, binary) => {
        let id: string | undefined
        try {
          if (binary || !Buffer.isBuffer(data)) {
            ws.close(1003, 'Text messages required')
            return
          }
          const msg: unknown = JSON.parse(data.toString('utf8'))
          if (
            !object(msg) ||
            typeof msg.id !== 'string' ||
            !msg.id ||
            msg.id.length > 128 ||
            typeof msg.action !== 'string'
          ) {
            ws.close(1007, 'Invalid request')
            return
          }
          id = msg.id
          if (
            data.length > maxBodyBytes &&
            !['save-resource', 'save-scan-source'].includes(msg.action)
          )
            throw new RequestError('请求超过 32 MiB', 413)
          const requestId = id
          const result = await service.run(msg.action, msg.payload, {
            onProgress: (progress) => {
              send(ws, { id: requestId, event: 'progress', progress })
            },
          })
          send(ws, { id, result })
        } catch (error) {
          if (id === undefined) {
            ws.close(1007, 'Invalid JSON')
            return
          }
          send(ws, {
            id,
            error:
              errorCode(error) === 'ELOCKED'
                ? '另一个 AgentWeave 操作正在进行，请稍后重试。'
                : errorMessage(error),
          })
        }
      })
    })
  })
  server.once('close', () => {
    stopWatching()
    sockets.close()
  })
  try {
    await once(server, 'listening')
  } catch (error) {
    stopWatching()
    sockets.close()
    throw error
  }
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('无法读取本机监听端口。')
  return { server, url: `http://${hostname}:${address.port}` }
}
