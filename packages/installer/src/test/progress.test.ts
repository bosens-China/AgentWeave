import { packBuildArtifacts } from '@agentweave/core'
import {
  RELEASE_BUNDLE_FILE,
  type OperationProgressEvent,
} from '@agentweave/protocol'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCleanupCli, runInstallerCli, runUninstallCli } from '../cli.js'
import { createTerminalProgressReporter } from '../progress.js'
import { acquireArchiveUrlSource } from '../release.js'
import { createAndBuildPluginRepo, makeTempDir } from './installer-fixture.js'

function makeMemoryStream(isTTY = false) {
  const chunks: string[] = []
  return {
    isTTY,
    chunks,
    text: () => chunks.join(''),
    write(chunk: string) {
      chunks.push(chunk)
      return true
    },
  }
}

describe('@agentweave/install zero-dependency terminal progress reporter', () => {
  it('stays completely silent when json is true', () => {
    const stream = makeMemoryStream(true)
    const controller = createTerminalProgressReporter({
      stream,
      tty: true,
      json: true,
    })
    controller.report({
      phase: 'acquire',
      status: 'start',
      message: '正在下载',
    })
    controller.report({
      phase: 'acquire',
      status: 'update',
      message: '正在下载',
      bytesLoaded: 1024 * 1024,
      bytesTotal: 2 * 1024 * 1024,
    })
    controller.report({
      phase: 'acquire',
      status: 'success',
      message: '已完成',
      durationMs: 120,
    })
    controller.stop()
    expect(stream.text()).toBe('')
  })

  it('renders native spinner, download MB, duration, and ✓/✗/⊘ in TTY mode and clears cleanly on stop()', async () => {
    const stream = makeMemoryStream(true)
    const controller = createTerminalProgressReporter({
      stream,
      tty: true,
      json: false,
      intervalMs: 15,
    })

    try {
      controller.report({
        phase: 'acquire',
        status: 'start',
        message: '正在下载远程归档',
      })
      await new Promise((resolve) => setTimeout(resolve, 40))
      controller.report({
        phase: 'acquire',
        status: 'update',
        message: '正在下载远程归档',
        bytesLoaded: 1.5 * 1024 * 1024,
        bytesTotal: 3 * 1024 * 1024,
      })
      controller.report({
        phase: 'acquire',
        status: 'success',
        message: '已下载远程归档',
        bytesLoaded: 3 * 1024 * 1024,
        bytesTotal: 3 * 1024 * 1024,
        durationMs: 1250,
      })
      controller.report({
        phase: 'target',
        status: 'skip',
        message: '跳过 Pi',
        current: 1,
        total: 2,
      })
      controller.report({
        phase: 'target',
        status: 'error',
        message: '安装失败 Cursor',
        current: 2,
        total: 2,
        durationMs: 85,
      })
      // Start an unfinished spinner and verify stop() clears line and stops timer
      controller.report({
        phase: 'cleanup',
        status: 'start',
        message: '正在清理',
      })
    } finally {
      controller.stop()
    }

    const countAfterStop = stream.chunks.length
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(stream.chunks.length).toBe(countAfterStop)

    const output = stream.text()
    expect(output).toContain('\r\x1b[2K')
    expect(output).toContain('1.50 / 3.00 MB (50%)')
    expect(output).toContain(
      '✓ 已下载远程归档 (3.00 / 3.00 MB (100%) · 1.3s)\n',
    )
    expect(output).toContain('⊘ [1/2] 跳过 Pi\n')
    expect(output).toContain('✗ [2/2] 安装失败 Cursor (85ms)\n')
  })

  it('outputs clean line-by-line logs with zero \\r or ANSI codes in non-TTY mode', () => {
    const stream = makeMemoryStream(false)
    const controller = createTerminalProgressReporter({
      stream,
      tty: false,
      json: false,
    })

    controller.report({
      phase: 'acquire',
      status: 'start',
      message: '正在下载归档',
    })
    controller.report({
      phase: 'acquire',
      status: 'update',
      message: '正在下载归档',
      bytesLoaded: 0.5 * 1024 * 1024,
      bytesTotal: 2 * 1024 * 1024,
    })
    controller.report({
      phase: 'acquire',
      status: 'update',
      message: '正在下载归档',
      bytesLoaded: 1.0 * 1024 * 1024,
      bytesTotal: 2 * 1024 * 1024,
    })
    controller.report({
      phase: 'acquire',
      status: 'success',
      message: '已下载归档',
      bytesLoaded: 2 * 1024 * 1024,
      bytesTotal: 2 * 1024 * 1024,
      durationMs: 320,
    })
    controller.report({
      phase: 'target',
      status: 'skip',
      message: '未检测到目标',
    })
    controller.stop()

    const output = stream.text()
    expect(output).not.toContain('\r')
    expect(output).not.toContain('\x1b[')
    expect(output).toContain('· 正在下载归档\n')
    expect(output).toContain('0.50 / 2.00 MB (25%)')
    expect(output).toContain('1.00 / 2.00 MB (50%)')
    expect(output).toContain('✓ 已下载归档 (2.00 / 2.00 MB (100%) · 320ms)\n')
    expect(output).toContain('⊘ 未检测到目标\n')
  })

  it('streams response.body in release.ts and reports progressive bytesLoaded and bytesTotal', async () => {
    const dir = await makeTempDir('aw-stream-progress-')
    const repo = join(dir, 'repo')
    await createAndBuildPluginRepo(repo)
    const packed = await packBuildArtifacts({
      from: repo,
      outFile: join(dir, RELEASE_BUNDLE_FILE),
    })
    const fullBytes = await readFile(packed.archivePath)
    const mid = Math.floor(fullBytes.byteLength / 2)
    const chunk1 = new Uint8Array(fullBytes.subarray(0, mid))
    const chunk2 = new Uint8Array(fullBytes.subarray(mid))

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk1)
        controller.enqueue(chunk2)
        controller.close()
      },
    })

    const events: OperationProgressEvent[] = []
    const acquired = await acquireArchiveUrlSource({
      url: 'https://cdn.example.test/kit/agentweave-dist.tar.gz',
      fetchImpl: async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-length': String(fullBytes.byteLength) },
        }),
      onProgress: (event) => events.push(event),
    })

    try {
      const byteUpdates = events.filter(
        (e) => e.status === 'update' && typeof e.bytesLoaded === 'number',
      )
      expect(byteUpdates.length).toBeGreaterThanOrEqual(2)
      expect(byteUpdates[0].bytesLoaded).toBe(chunk1.byteLength)
      expect(byteUpdates[0].bytesTotal).toBe(fullBytes.byteLength)
      expect(byteUpdates[byteUpdates.length - 1].bytesLoaded).toBe(
        fullBytes.byteLength,
      )
      expect(
        events.some(
          (e) =>
            e.phase === 'acquire' &&
            e.status === 'success' &&
            e.message.includes('已解压'),
        ),
      ).toBe(true)
    } finally {
      await acquired.cleanup()
    }
  })

  it('wires progress into install, uninstall, and cleanup CLIs and keeps --json completely silent on progress stream', async () => {
    const dir = await makeTempDir('aw-cli-progress-')
    const repo = join(dir, 'repo')
    const home = join(dir, 'home')
    await mkdir(join(home, '.cursor'), { recursive: true })
    await createAndBuildPluginRepo(repo)

    // 1. --json install: ZERO output on progressStream, valid JSON on log
    const jsonProgressStream = makeMemoryStream(true)
    const jsonLogs: string[] = []
    await runInstallerCli({
      argv: [repo, '-t', 'cursor', '--yes', '--json'],
      home,
      interactive: false,
      log: (line) => jsonLogs.push(line),
      progressStream: jsonProgressStream,
      progressTty: true,
    })
    expect(jsonProgressStream.text()).toBe('')
    expect(JSON.parse(jsonLogs.join('\n')).plugins).toEqual(['demo-kit'])

    // 2. Non-TTY install: clean lines without \r / ANSI
    const nonTtyStream = makeMemoryStream(false)
    await runInstallerCli({
      argv: [repo, '-t', 'cursor', '--yes'],
      home,
      interactive: false,
      log: () => {},
      progressStream: nonTtyStream,
      progressTty: false,
    })
    expect(nonTtyStream.text()).not.toContain('\r')
    expect(nonTtyStream.text()).not.toContain('\x1b[')
    expect(nonTtyStream.text()).toContain('✓ 已检测')
    expect(nonTtyStream.text()).toContain('✓ [1/1] 已安装 Cursor · demo-kit')

    // 3. Uninstall CLI progress (non-TTY + --json silent)
    const uninstallJsonStream = makeMemoryStream(true)
    const uninstallJsonLogs: string[] = []
    await runUninstallCli({
      argv: ['uninstall', 'demo-kit', '-t', 'cursor', '--dry-run', '--json'],
      home,
      interactive: false,
      log: (line) => uninstallJsonLogs.push(line),
      progressStream: uninstallJsonStream,
      progressTty: true,
    })
    expect(uninstallJsonStream.text()).toBe('')
    expect(JSON.parse(uninstallJsonLogs.join('\n')).pluginName).toBe('demo-kit')

    const uninstallStream = makeMemoryStream(false)
    await runUninstallCli({
      argv: ['uninstall', 'demo-kit', '-t', 'cursor', '--yes'],
      home,
      interactive: false,
      log: () => {},
      progressStream: uninstallStream,
      progressTty: false,
    })
    expect(uninstallStream.text()).toContain('✓ [1/1] 已卸载 Cursor · demo-kit')

    // 4. Cleanup CLI progress (non-TTY + --json silent)
    const cleanupJsonStream = makeMemoryStream(true)
    const cleanupJsonLogs: string[] = []
    await runCleanupCli({
      argv: ['cleanup', '--all', '--dry-run', '--json'],
      home,
      interactive: false,
      log: (line) => cleanupJsonLogs.push(line),
      progressStream: cleanupJsonStream,
      progressTty: true,
    })
    expect(cleanupJsonStream.text()).toBe('')
    expect(JSON.parse(cleanupJsonLogs.join('\n')).items).toEqual([])

    const cleanupStream = makeMemoryStream(false)
    await runCleanupCli({
      argv: ['cleanup', '--all', '--dry-run'],
      home,
      interactive: false,
      log: () => {},
      progressStream: cleanupStream,
      progressTty: false,
    })
    expect(cleanupStream.text()).toContain('✓ 已扫描插件残留')
  })
})
