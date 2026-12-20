/** @fileoverview 验证对话运行态的历史回放、流式错误恢复、上下文用量与挂起提问收口行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import type { AssistantSessionDetail } from '@dt/contracts'

import {
  useAiConversation,
  type AiConversation,
} from '@/composables/useAiConversation'
import { __resetAskHandler, askUser } from '@/features/ai/askBridge'
import { __resetAiPorts, setAiPorts } from '@/features/ai/ports'

/**
 * 构造仅含单条用户消息与计划的会话详情。
 * @param text 用户消息文本
 */
function detailOf(text: string): AssistantSessionDetail {
  return {
    id: 's1',
    user_id: 'u1',
    title: '',
    surface_kind: 'dashboard-editor',
    surface_ref: null,
    is_archived: false,
    row_version: 1,
    last_error: null,
    model_profile: null,
    reasoning_effort: null,
    created_at: '',
    updated_at: '',
    messages: [
      {
        id: 'm1',
        session_id: 's1',
        seq: 1,
        role: 'user',
        content_json: { text },
        usage_json: null,
        steps: [],
        created_at: '',
      },
    ],
    plan_json: {
      title: '计划',
      state: 'active',
      items: [{ title: '第一步', status: 'pending', note: '' }],
    },
  }
}

let scope: EffectScope | null = null

/** 在独立响应式作用域中创建测试对话实例。 */
function conversation(): AiConversation {
  scope = effectScope()
  const chat = scope.run(() =>
    useAiConversation(
      () => 's1',
      () => ({ kind: 'dashboard-editor', label: '大屏编辑器' }),
    ),
  )
  if (chat === undefined) throw new Error('对话没造出来')
  return chat
}

afterEach(() => {
  scope?.stop()
  scope = null
  __resetAiPorts()
  __resetAskHandler()
})

// 挂起提问示例载荷
const ASK = {
  question: '这一格的值从哪来？',
  options: [{ value: 'opcua', label: '实时点位' }],
  allow_multiple: false,
  allow_free_text: false,
  free_text_label: null,
}

/** 验证历史回放行为。 */
describe('restore', () => {
  /** 验证回放会整份替换时间线并恢复计划。 */
  it('整份替换时间线并恢复计划', () => {
    const chat = conversation()
    chat.note('先前的一句')
    chat.restore(detailOf('帮我绑点'))
    expect(chat.entries.value.map((one) => [one.role, one.text])).toEqual([
      ['user', '帮我绑点'],
    ])
    expect(chat.plan.value?.title).toBe('计划')
  })

  /** 验证回合运行期间回放不会覆盖当前状态。 */
  it('回合正跑着时纹丝不动', async () => {
    setAiPorts({
      advance: async function* (_id, _body, signal) {
        yield ''
        await new Promise<void>((resolve) => {
          if (signal?.aborted !== false) {
            resolve()
            return
          }
          signal.addEventListener('abort', () => resolve())
        })
      },
    })
    const chat = conversation()
    const running = chat.send('绑一下')
    await vi.waitFor(() => expect(chat.isRunning.value).toBe(true))
    chat.restore(detailOf('旧账'))
    expect(chat.entries.value.map((one) => one.text)).toEqual(['绑一下'])
    expect(chat.plan.value).toBeNull()
    chat.stop()
    await running
  })
})

/** 验证流开启失败时的状态收口。 */
describe('流开不起来', () => {
  /** 验证流开启失败时展示错误并退出运行态。 */
  it('如实说一句并且从「正在跑」上下来', async () => {
    setAiPorts({
      // eslint-disable-next-line require-yield
      advance: async function* () {
        await Promise.resolve()
        throw new Error('事件流打不开')
      },
    })
    const chat = conversation()

    await chat.send('绑一下')

    expect(chat.entries.value.map((one) => [one.role, one.text])).toEqual([
      ['user', '绑一下'],
      ['error', '事件流打不开'],
    ])
    expect(chat.isRunning.value).toBe(false)
  })
})

/** 验证流开启失败后的后续发送能力。 */
describe('流开不起来之后', () => {
  /** 验证失败后仍可正常发送下一条消息。 */
  it('下一句照样发得出去', async () => {
    let attempt = 0
    setAiPorts({
      advance: async function* () {
        attempt += 1
        await Promise.resolve()
        if (attempt === 1) throw new Error('事件流打不开')
        yield 'event: turn.done\ndata: {"reply": "好"}\n\n'
      },
    })
    const chat = conversation()

    await chat.send('第一句')
    await chat.send('第二句')

    expect(chat.isRunning.value).toBe(false)
    expect(chat.entries.value.map((one) => [one.role, one.text])).toEqual([
      ['user', '第一句'],
      ['error', '事件流打不开'],
      ['user', '第二句'],
      ['assistant', '好'],
    ])
  })
})

/** 验证提示消息追加行为。 */
describe('note', () => {
  /** 验证提示消息会以 note 角色追加到时间线末尾。 */
  it('添在时间线末尾，角色是 note', () => {
    const chat = conversation()
    chat.note('没能读回历史')
    expect(chat.entries.value.map((one) => [one.role, one.text])).toEqual([
      ['note', '没能读回历史'],
    ])
  })
})

/** 验证上下文用量与压缩状态事件处理。 */
describe('上下文事件', () => {
  /** 验证压缩期间失败后重置用量并保留错误提示。 */
  it('压缩期间上游失败后恢复待更新状态，保留明确的错误提示', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield `event: context\ndata: ${JSON.stringify({
          used_tokens: 28000,
          max_tokens: 32768,
          percent: 85,
          is_estimated: true,
          state: 'compressing',
          compression_count: 0,
        })}\n\n`
        throw new Error('连接中断')
      },
    })
    const chat = conversation()
    await chat.send('继续')
    expect(chat.contextUsage.value).toBeNull()
    expect(chat.isRunning.value).toBe(false)
    expect(chat.entries.value.at(-1)?.text).toBe('连接中断')
  })

  /** 验证运行中实时更新用量且停止后清空压缩态。 */
  it('回合尚未结束时已经显示用量与压缩状态，停止后不滞留压缩中', async () => {
    setAiPorts({
      advance: async function* (_id, _body, signal) {
        yield `event: context\ndata: ${JSON.stringify({
          used_tokens: 28000,
          max_tokens: 32768,
          percent: 85,
          is_estimated: true,
          state: 'compressing',
          compression_count: 0,
        })}\n\n`
        await new Promise<void>((resolve) => {
          if (signal?.aborted !== false) return resolve()
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    })
    const chat = conversation()
    const pending = chat.send('继续')
    await vi.waitFor(() =>
      expect(chat.contextUsage.value?.state).toBe('compressing'),
    )
    expect(chat.isRunning.value).toBe(true)
    expect(chat.contextUsage.value?.percent).toBe(85)
    chat.stop()
    expect(chat.contextUsage.value).toBeNull()
    await pending
  })

  /** 验证清空与恢复其它历史时会重置旧用量。 */
  it('流中实时更新，清空与恢复其它历史时不保留旧预算', async () => {
    const usage = {
      used_tokens: 8192,
      max_tokens: 32768,
      percent: 25,
      is_estimated: true,
      state: 'compressed',
      compression_count: 1,
    }
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield `event: context\ndata: ${JSON.stringify(usage)}\n\n`
        yield 'event: turn.done\ndata: {"reply":"完成"}\n\n'
      },
    })
    const chat = conversation()
    await chat.send('继续')
    expect(chat.contextUsage.value).toEqual(usage)
    chat.clear()
    expect(chat.contextUsage.value).toBeNull()
    await chat.send('继续')
    chat.restore(detailOf('另一段历史'))
    expect(chat.contextUsage.value).toBeNull()
  })

  /** 验证畸形用量事件不会中断回合流程。 */
  it('忽略畸形用量帧，后续合法帧及回合仍继续', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield 'event: context\ndata: {"percent":99}\n\n'
        yield 'event: turn.done\ndata: {"reply":"完成"}\n\n'
      },
    })
    const chat = conversation()
    await chat.send('继续')
    expect(chat.contextUsage.value).toBeNull()
    expect(chat.entries.value.at(-1)?.text).toBe('完成')
  })
})

/** 验证挂起提问的自动取消收口。 */
describe('挂着的提问一定收得了口', () => {
  /** 验证清空会话时挂起提问会被取消。 */
  it('清空这一屏时结成取消', async () => {
    const chat = conversation()
    const pending = askUser(ASK)
    await vi.waitFor(() => {
      expect(chat.isAsking.value).toBe(true)
    })

    chat.clear()

    await expect(pending).resolves.toMatchObject({ is_cancelled: true })
    expect(chat.isAsking.value).toBe(false)
  })

  /** 验证发送新消息时挂起提问会被取消。 */
  it('用户改口另发一句时，上一条挂着的提问也结掉', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield ''
      },
    })
    const chat = conversation()
    const pending = askUser(ASK)
    await vi.waitFor(() => {
      expect(chat.isAsking.value).toBe(true)
    })

    await chat.send('算了，换个说法')

    await expect(pending).resolves.toMatchObject({ is_cancelled: true })
    expect(chat.isAsking.value).toBe(false)
  })
})
