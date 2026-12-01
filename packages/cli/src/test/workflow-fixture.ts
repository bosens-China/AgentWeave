import type { SocketResponse } from '@agentweave/protocol'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { createService } from '../service/index.js'
import { installFixtureAgents } from './installed-fixture.js'

export async function connectSocket(
  url: string,
  origin: string | undefined = url,
  path = '/ws',
) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + path, { origin })
  await once(socket, 'open')
  return socket
}

export function nextFrame(
  socket: WebSocket,
  matches: (frame: SocketResponse) => boolean,
) {
  return new Promise<SocketResponse>((resolve, reject) => {
    function cleanup() {
      socket.off('message', receive)
      socket.off('close', closed)
    }
    function closed() {
      cleanup()
      reject(new Error('connection closed'))
    }
    function receive(data: Buffer) {
      const frame = JSON.parse(data.toString()) as SocketResponse
      if (matches(frame)) {
        cleanup()
        resolve(frame)
      }
    }
    socket.on('message', receive)
    socket.once('close', closed)
  })
}

export function rpc(
  socket: WebSocket,
  id: string,
  action: string,
  payload: unknown = {},
) {
  const response = nextFrame(
    socket,
    (frame) => 'id' in frame && frame.id === id,
  )
  socket.send(JSON.stringify({ id, action, payload }))
  return response
}

const fixtureDirectories: string[] = []

export async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'agentweave-workflow-'))
  fixtureDirectories.push(home)
  await installFixtureAgents(
    home,
    'cursor',
    'codex',
    'claude',
    'qwen',
    'opencode',
  )
  return {
    home,
    service: createService({ home, root: join(home, 'AgentWeave') }),
  }
}

export async function writeSkill(
  home: string,
  directory: string,
  id: string,
  body: string,
) {
  const path = join(home, directory, id)
  await mkdir(path, { recursive: true })
  const file = join(path, 'SKILL.md')
  await writeFile(
    file,
    `---\nname: ${id}\ndescription: Fixture skill\n---\n${body}\n`,
  )
  return file
}

afterEach(async () => {
  await Promise.all(
    fixtureDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  )
})
