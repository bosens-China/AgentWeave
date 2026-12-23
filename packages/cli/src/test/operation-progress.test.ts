import type {
  OperationProgressEvent,
  SocketResponse,
} from '@agentweave/protocol'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createCliProgressRenderer } from '../cli-progress.js'
import { runCli } from '../cli-runner.js'
import { startServer } from '../server.js'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

let home: string
let root: string
let service: ReturnType<typeof createService>

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'aw-progress-'))
  root = join(home, 'AgentWeave')
  await installFixtureAgents(home, 'cursor')
  service = createService({ home, root })
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('operation progress across service, WebSocket, and CLI', () => {
  it('emits structured progress events from service.run while staying backward compatible', async () => {
    await service.run('create-resource', {
      kind: 'skill',
      id: 'hello',
      description: 'Hello skill',
      text: 'Say hello.',
    })
    const preview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['skill'],
    })

    const events: OperationProgressEvent[] = []
    await service.run(
      'apply-sync',
      { targetId: 'cursor', kinds: ['skill'], revision: preview.revision },
      { onProgress: (event) => events.push(event) },
    )

    expect(events.some((e) => e.phase === 'plan' && e.status === 'start')).toBe(
      true,
    )
    expect(
      events.some((e) => e.phase === 'step' && e.status === 'success'),
    ).toBe(true)
    expect(
      events.some((e) => e.phase === 'cleanup' && e.status === 'success'),
    ).toBe(true)
    expect(
      events.some(
        (e) =>
          e.phase === 'done' &&
          e.status === 'success' &&
          typeof e.durationMs === 'number',
      ),
    ).toBe(true)

    const cleanupEvents: OperationProgressEvent[] = []
    await service.run(
      'apply-plugin-cleanup',
      { dryRun: true },
      { onProgress: (event) => cleanupEvents.push(event) },
    )
    expect(
      cleanupEvents.some(
        (e) => e.phase === 'cleanup' && e.status === 'success',
      ),
    ).toBe(true)
    expect(
      cleanupEvents.some((e) => e.phase === 'done' && e.status === 'success'),
    ).toBe(true)

    // Local adapter install progress
    const adapterFile = join(home, 'custom-adapter.mjs')
    await writeFile(
      adapterFile,
      `export default {
        id: 'mytool',
        name: 'MyTool',
        root: '~/.mytool',
      }\n`,
    )
    const adapterEvents: OperationProgressEvent[] = []
    const installed = await service.run(
      'install-adapter',
      { from: adapterFile },
      { onProgress: (event) => adapterEvents.push(event) },
    )
    expect(installed.id).toBe('mytool')
    expect(
      adapterEvents.some(
        (e) => e.phase === 'acquire' && e.status === 'success',
      ),
    ).toBe(true)
  })

  it('pushes { id, event: "progress", progress } frames over /ws before the final result', async () => {
    await service.run('create-resource', {
      kind: 'skill',
      id: 'ws-skill',
      description: 'WS skill',
      text: 'Hello over WS.',
    })
    const preview = await service.run('preview-sync', {
      targetId: 'cursor',
      kinds: ['skill'],
    })

    const { server, url } = await startServer(service, { port: 0 })
    const wsUrl = url.replace(/^http:/, 'ws:') + '/ws'
    const ws = new WebSocket(wsUrl, {
      headers: { Origin: url },
    })
    try {
      await once(ws, 'open')
      const received: SocketResponse[] = []
      const finished = new Promise<void>((resolve, reject) => {
        ws.on('message', (raw) => {
          const parsed = JSON.parse(raw.toString()) as SocketResponse
          received.push(parsed)
          if ('id' in parsed && !('event' in parsed)) {
            if ('error' in parsed) reject(new Error(parsed.error))
            else resolve()
          }
        })
        ws.on('error', reject)
      })
      ws.send(
        JSON.stringify({
          id: 'req-42',
          action: 'apply-sync',
          payload: {
            targetId: 'cursor',
            kinds: ['skill'],
            revision: preview.revision,
          },
        }),
      )
      await finished

      const progressFrames = received.filter(
        (msg): msg is Extract<SocketResponse, { event: 'progress' }> =>
          'event' in msg && msg.event === 'progress',
      )
      expect(progressFrames.length).toBeGreaterThanOrEqual(3)
      expect(progressFrames.every((msg) => msg.id === 'req-42')).toBe(true)
      const resultFrame = received.find(
        (msg) => 'id' in msg && !('event' in msg),
      )
      expect(resultFrame).toBeDefined()
      expect(received.indexOf(resultFrame!)).toBeGreaterThan(
        received.indexOf(progressFrames[0]),
      )
    } finally {
      ws.close()
      server.close()
    }
  })

  it('renders TTY spinner with duration, clean non-TTY lines without CR, and stays silent under --json', async () => {
    // 1. Direct unit test of createCliProgressRenderer in all 3 modes
    const ttyChunks: string[] = []
    const tty = createCliProgressRenderer({
      json: false,
      isTTY: true,
      writeStderr: (chunk) => ttyChunks.push(chunk),
    })
    tty.reporter!({
      phase: 'step',
      status: 'start',
      targetName: 'Cursor',
      message: '写入配置',
      current: 1,
      total: 2,
    })
    tty.reporter!({
      phase: 'step',
      status: 'success',
      targetName: 'Cursor',
      message: '写入配置',
      current: 1,
      total: 2,
      durationMs: 1250,
    })
    tty.stop()
    const ttyText = ttyChunks.join('')
    expect(ttyText).toContain('\r\x1b[2K')
    expect(ttyText).toContain('✓ [1/2] Cursor · 写入配置 (1.3s)\n')

    const nonTtyChunks: string[] = []
    const nonTty = createCliProgressRenderer({
      json: false,
      isTTY: false,
      writeStderr: (chunk) => nonTtyChunks.push(chunk),
    })
    nonTty.reporter!({
      phase: 'acquire',
      status: 'start',
      message: '下载包',
      bytesLoaded: 2048,
      bytesTotal: 4096,
    })
    nonTty.reporter!({
      phase: 'acquire',
      status: 'success',
      message: '下载包',
      durationMs: 420,
    })
    nonTty.stop()
    const nonTtyText = nonTtyChunks.join('')
    expect(nonTtyText).not.toContain('\r')
    expect(nonTtyText).not.toContain('\x1b')
    expect(nonTtyText).toContain('• 下载包 (2.0 KB / 4.0 KB)\n')
    expect(nonTtyText).toContain('✓ 下载包 (420ms)\n')

    const jsonChunks: string[] = []
    const silent = createCliProgressRenderer({
      json: true,
      isTTY: true,
      writeStderr: (chunk) => jsonChunks.push(chunk),
    })
    expect(silent.reporter).toBeUndefined()
    expect(jsonChunks).toEqual([])

    // 2. End-to-end runCli: --json emits zero stderr progress and valid JSON on stdout
    await service.run('create-resource', {
      kind: 'skill',
      id: 'cli-prog',
      description: 'CLI progress test',
      text: 'Hello CLI.',
    })
    const jsonStdout: string[] = []
    const jsonStderr: string[] = []
    await runCli({
      args: [
        '--root',
        root,
        'sync',
        'cursor',
        'skill',
        '--apply',
        '--yes',
        '--json',
      ],
      home,
      isTTY: true,
      write: (line) => jsonStdout.push(line),
      writeStderr: (chunk) => jsonStderr.push(chunk),
    })
    expect(jsonStderr).toEqual([])
    const jsonResult = JSON.parse(jsonStdout.join('\n'))
    expect(jsonResult.changes).toHaveLength(1)

    // 3. End-to-end runCli: non-TTY non-json emits clean progress lines on stderr
    await service.run('create-resource', {
      kind: 'skill',
      id: 'cli-prog-2',
      description: 'CLI progress test 2',
      text: 'Hello CLI 2.',
    })
    const plainStdout: string[] = []
    const plainStderr: string[] = []
    await runCli({
      args: ['--root', root, 'sync', 'cursor', 'skill', '--apply', '--yes'],
      home,
      isTTY: false,
      write: (line) => plainStdout.push(line),
      writeStderr: (chunk) => plainStderr.push(chunk),
    })
    const stderrJoined = plainStderr.join('')
    expect(stderrJoined).not.toContain('\r')
    expect(stderrJoined).not.toContain('\x1b')
    expect(stderrJoined).toContain('✓')
    expect(plainStdout.join('\n')).toContain('已完成同步')
  })
})
