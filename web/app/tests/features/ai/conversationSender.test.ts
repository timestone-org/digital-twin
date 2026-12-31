/**
 * @fileoverview 验证 conversationSender 在清屏或发起新回合后忽略旧回合迟到的回执与错误。
 */
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantContextUsage, AssistantPlan } from '@dt/contracts'

import { emptyLog, type ConversationLog } from '@/features/ai/conversationLog'
import { createSender, type RunState } from '@/features/ai/conversationSender'
import { __resetAiPorts, setAiPorts } from '@/features/ai/ports'
import * as turnRunner from '@/features/ai/turnRunner'

afterEach(() => {
  vi.restoreAllMocks()
  __resetAiPorts()
})

/** 回合发送器竞态隔离测试。 */
describe('createSender 回合竞态隔离', () => {
  /** 验证旧回合被清屏或取代后迟到事件不会污染当前时间线与状态。 */
  it('旧回合被清屏或新回合取代后，迟到的工具回执与错误不污染时间线', async () => {
    const captured: {
      sink: Parameters<typeof turnRunner.runTurn>[1] | null
      release: (() => void) | null
    } = { sink: null, release: null }
    let callCount = 0

    vi.spyOn(turnRunner, 'runTurn').mockImplementation((_input, sink) => {
      callCount += 1
      if (callCount === 1) {
        captured.sink = sink
        return new Promise<void>((resolve) => {
          captured.release = resolve
        })
      }
      sink.onDelta('text', '第二轮回复')
      sink.onDone('第二轮回复')
      return Promise.resolve()
    })

    setAiPorts({
      advance: () => {
        throw new Error('unexpected')
      },
      saveReceipts: () => Promise.resolve(),
    })

    const log = ref<ConversationLog>(emptyLog())
    const isRunning = ref(false)
    const plan = ref<AssistantPlan | null>(null)
    const contextUsage = ref<AssistantContextUsage | null>(null)
    const state: RunState = { running: null }

    const send = createSender({
      sessionId: () => 's1',
      surface: () => ({ kind: 'dashboard-editor', label: '大屏' }),
      state,
      isRunning,
      edit: (next) => {
        log.value = next(log.value)
      },
      plan,
      contextUsage,
      abort: () => {
        state.running?.abort()
        state.running = null
      },
    })

    const first = send('第一轮')
    expect(captured.sink).not.toBeNull()

    state.running?.abort()
    state.running = null
    log.value = emptyLog()
    await send('第二轮')

    captured.sink?.onToolsRun([
      {
        kind: 'tool',
        name: 'dashboard.edit',
        state: 'done',
        title: '旧工具',
        error: null,
      },
    ])
    captured.sink?.onError('旧回合回执保存失败')
    captured.sink?.onDelta('text', '旧回合残片')
    captured.sink?.onPlan({ title: '旧计划', state: 'active', items: [] })
    captured.sink?.onContext?.({
      used_tokens: 10,
      max_tokens: 100,
      percent: 10,
      state: 'ready',
      is_estimated: false,
      compression_count: 0,
    })
    captured.release?.()
    await first

    expect(log.value.entries.map((entry) => entry.role)).toEqual([
      'user',
      'assistant',
    ])
    expect(log.value.entries[1]?.text).toBe('第二轮回复')
    expect(plan.value).toBeNull()
    expect(contextUsage.value).toBeNull()
  })
})
