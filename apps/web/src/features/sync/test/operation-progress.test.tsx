import { describe, expect, it } from 'vitest'
import {
  appendProgressStep,
  type ProgressStepItem,
} from '../../../lib/progress'

describe('appendProgressStep', () => {
  it('merges start -> update -> success in place and keeps distinct steps separate', () => {
    let steps: ProgressStepItem[] = []
    steps = appendProgressStep(steps, {
      phase: 'plan',
      status: 'start',
      targetId: 'cursor',
      targetName: 'Cursor',
      message: '校验同步计划',
    })
    expect(steps).toHaveLength(1)
    expect(steps[0].status).toBe('start')

    steps = appendProgressStep(steps, {
      phase: 'plan',
      status: 'success',
      targetId: 'cursor',
      targetName: 'Cursor',
      message: '校验同步计划',
      durationMs: 42,
    })
    expect(steps).toHaveLength(1)
    expect(steps[0].status).toBe('success')
    expect(steps[0].durationMs).toBe(42)

    steps = appendProgressStep(steps, {
      phase: 'step',
      status: 'start',
      targetId: 'cursor',
      targetName: 'Cursor',
      message: '安装插件 alpha',
      current: 1,
      total: 2,
    })
    steps = appendProgressStep(steps, {
      phase: 'step',
      status: 'update',
      targetId: 'cursor',
      targetName: 'Cursor',
      message: '安装插件 alpha',
      current: 1,
      total: 2,
      bytesLoaded: 1024,
      bytesTotal: 2048,
    })
    steps = appendProgressStep(steps, {
      phase: 'step',
      status: 'error',
      targetId: 'cursor',
      targetName: 'Cursor',
      message: '安装插件 alpha',
      current: 1,
      total: 2,
      durationMs: 310,
    })
    expect(steps).toHaveLength(2)
    expect(steps[1].status).toBe('error')
    expect(steps[1].durationMs).toBe(310)
  })
})
