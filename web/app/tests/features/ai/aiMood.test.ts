/** @fileoverview 助手图标表情推导的状态优先级契约。 */
import { describe, expect, it } from 'vitest'

import { resolveAiMood } from '@/features/ai/aiMood'
import type { ChatEntry } from '@/features/ai/conversationLog'

function stepEntry(state: string): ChatEntry {
  return {
    id: 's1',
    role: 'step',
    text: '',
    step: {
      kind: 'server_tool',
      name: 'points.search',
      state,
      title: '检索点位',
      error: null,
    },
  }
}

describe('resolveAiMood', () => {
  it('反问态优先级最高，提示用户需要确认', () => {
    expect(
      resolveAiMood({
        isAsking: true,
        isRunning: true,
        isPickingModel: true,
        entries: [stepEntry('running')],
      }),
    ).toBe('asking')
  })

  it('切换模型时进入思考态', () => {
    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: false,
        isPickingModel: true,
      }),
    ).toBe('thinking')
  })

  it('闲置时保持待机态', () => {
    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: false,
      }),
    ).toBe('idle')
  })

  it('流式输出正文或执行步骤时进入工作态', () => {
    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: true,
        entries: [
          { id: 'a1', role: 'assistant', text: '正在整理', isStreaming: true },
        ],
      }),
    ).toBe('working')

    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: true,
        entries: [stepEntry('running')],
      }),
    ).toBe('working')

    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: true,
        entries: [stepEntry('awaiting_client')],
      }),
    ).toBe('working')
  })

  it('思考流、空时间线或非活动末尾条目时保持思考态', () => {
    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: true,
        entries: [],
      }),
    ).toBe('thinking')

    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: true,
        entries: [{ id: 'r1', role: 'reasoning', text: '分析中' }],
      }),
    ).toBe('thinking')

    expect(
      resolveAiMood({
        isAsking: false,
        isRunning: true,
        entries: [stepEntry('succeeded')],
      }),
    ).toBe('thinking')
  })
})
