/** @fileoverview 验证知识库对话状态管理对消息发送、重试复用、反问交互、停止、历史回放与流式合批的行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, isReactive, watch, type EffectScope } from 'vue'
import {
  ASSISTANT_ASK_TOOL,
  type KnowledgeChatSessionDetail,
} from '@dt/contracts'

import {
  useKnowledgeConversation,
  type KnowledgeConversation,
} from '@/composables/useKnowledgeConversation'
import { __resetAskHandler } from '@/features/ai/askBridge'

/**
 * 构造单条 SSE 事件帧文本。
 * @param name 事件名称
 * @param body 事件数据载荷
 */
function frame(name: string, body: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
}

/**
 * 构造包含单条用户消息的会话详情夹具。
 * @param text 用户消息文本
 * @param failed 是否标记该轮对话失败
 */
function detailOf(text: string, failed = false): KnowledgeChatSessionDetail {
  return {
    id: 's1',
    user_id: 'u1',
    title: '',
    base_scope: null,
    is_archived: false,
    row_version: 1,
    last_error: failed ? '这一轮没跑完，请重试' : null,
    created_at: '',
    updated_at: '',
    messages: [
      {
        id: 'm1',
        session_id: 's1',
        seq: 1,
        role: 'user',
        content_json: failed ? { text, turn_failed: true } : { text },
        usage_json: null,
        steps: [],
        citations: [],
        created_at: '',
      },
    ],
  }
}

/**
 * 构造按轮次脚本产出事件帧的模拟推进函数。
 * @param script 各轮推进依次产出的事件帧列表
 * @param gate 用于暂停最后一轮结束的可选闸门 Promise
 */
function advanceOf(script: string[][], gate?: Promise<void>) {
  let round = 0
  /** 按轮次依次产出当前脚本中的事件帧。 */
  async function* advance(): AsyncGenerator<string> {
    const frames = script[round] ?? []
    round += 1
    for (const one of frames) {
      await Promise.resolve()
      yield one
    }
    if (gate !== undefined && round >= script.length) await gate
  }
  return advance
}

let scope: EffectScope | null = null

/**
 * 在独立作用域内创建知识库对话实例。
 * @param advance 模拟回合推进的异步生成器工厂
 */
function conversation(
  advance: () => AsyncGenerator<string>,
): KnowledgeConversation {
  scope = effectScope()
  const chat = scope.run(() => useKnowledgeConversation(() => 's1', advance))
  if (chat === undefined) throw new Error('对话没造出来')
  return chat
}

afterEach(() => {
  scope?.stop()
  scope = null
  __resetAskHandler()
})

/** 知识库对话运行态契约测试。 */
describe('知识库对话的运行态', () => {
  /** 验证发送消息后立即追加用户条目并在流结束后生成助手回复。 */
  it('发一句：自己说的立刻上时间线，答复流完落成助手的一条', async () => {
    const chat = conversation(
      advanceOf([
        [
          frame('message.delta', { channel: 'text', text: '上限 ' }),
          frame('message.delta', { channel: 'text', text: '65 ℃' }),
          frame('turn.done', { reply: '上限 65 ℃' }),
        ],
      ]),
    )

    await chat.send('上限多少')

    const roles = chat.entries.value.map((one) => one.role)
    expect(roles).toEqual(['user', 'assistant'])
    expect(chat.entries.value[1]?.text).toBe('上限 65 ℃')
    expect(chat.isRunning.value).toBe(false)
  })

  /** 验证会话恢复后重复发送失败提问时复用原气泡并支持再次重试。 */
  it('重开后同问重试复用原气泡，再次失败仍可重试', async () => {
    const chat = conversation(
      advanceOf([
        [frame('error', { message: '暂时失败' })],
        [frame('turn.done', { reply: '已查询' })],
      ]),
    )
    chat.restore(detailOf('上限多少', true))
    const original = chat.entries.value[0]

    await chat.send('上限多少')

    expect(chat.entries.value.map((entry) => entry.role)).toEqual([
      'user',
      'error',
    ])
    expect(chat.entries.value[0]?.id).toBe(original?.id)

    await chat.send('上限多少')

    expect(chat.entries.value.map((entry) => entry.role)).toEqual([
      'user',
      'assistant',
    ])
    expect(chat.entries.value[0]?.id).toBe(original?.id)
  })

  /** 验证仅末尾带失败标记且文本相同时才复用原用户气泡。 */
  it.each([
    [true, '下限多少'],
    [false, '上限多少'],
  ])('只有末尾标记的同问才复用气泡 (%s, %s)', async (failed, next) => {
    const chat = conversation(
      advanceOf([[frame('turn.done', { reply: '已查询' })]]),
    )
    chat.restore(detailOf('上限多少', failed))

    await chat.send(next)

    expect(
      chat.entries.value
        .filter((entry) => entry.role === 'user')
        .map((entry) => entry.text),
    ).toEqual(['上限多少', next])
  })

  /** 验证收到反问请求时展示卡片并锁定输入，作答后解锁并继续回合。 */
  it('反问：卡片摆上时间线、输入上锁；用户点了就解锁并继续', async () => {
    const chat = conversation(
      advanceOf([
        [
          frame('client_tool.request', {
            calls: [
              {
                call_id: 'q1',
                name: ASSISTANT_ASK_TOOL,
                arguments: {
                  question: '哪台？',
                  options: [
                    { value: 'k1', label: '1 号' },
                    { value: 'k2', label: '2 号' },
                  ],
                },
              },
            ],
          }),
        ],
        [frame('turn.done', { reply: '1 号上限 65 ℃' })],
      ]),
    )

    const sending = chat.send('上限多少')
    await vi.waitFor(() => expect(chat.isAsking.value).toBe(true))

    const ask = chat.entries.value.find((one) => one.role === 'ask')
    expect(ask?.ask?.answer).toBeNull()
    expect(chat.isAsking.value).toBe(true)

    chat.answerAsk(ask?.id ?? '', {
      picked: ['k1'],
      free_text: null,
      is_cancelled: false,
    })
    await sending

    expect(chat.isAsking.value).toBe(false)
    expect(chat.entries.value.at(-1)?.text).toBe('1 号上限 65 ℃')
  })

  /** 验证停止回合后结束运行并追加停止提示条目。 */
  it('停下：挂着的提问结成取消，时间线上留一句「已停下」', async () => {
    /** 释放挂起的回合闸门。 */
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const chat = conversation(advanceOf([[]], gate))

    const sending = chat.send('问')
    await Promise.resolve()
    chat.stop()
    release()
    await sending

    expect(chat.isRunning.value).toBe(false)
    expect(chat.entries.value.at(-1)?.text).toBe('已停下')
  })

  /** 验证回放会话详情时完整替换现有时间线。 */
  it('回放整份替换时间线', () => {
    const chat = conversation(advanceOf([[]]))
    chat.note('先前的一句')

    chat.restore(detailOf('库里那句'))

    expect(chat.entries.value.map((one) => one.text)).toEqual(['库里那句'])
  })

  /** 验证回合运行期间调用回放不会覆盖当前时间线。 */
  it('正跑着回合时回放纹丝不动', async () => {
    /** 释放挂起的回合闸门。 */
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const chat = conversation(advanceOf([[]], gate))

    const sending = chat.send('直播中')
    await Promise.resolve()
    chat.restore(detailOf('库里那句'))

    expect(chat.entries.value.map((one) => one.text)).toEqual(['直播中'])
    release()
    await sending
  })
})

/** 验证高频流式增量会合批更新、完整保留内容且条目列表不为深层响应式对象。 */
it('密集流式增量合批发布，完整答案不丢字且历史不建深层代理', async () => {
  const chunks = Array.from({ length: 500 }, () =>
    frame('message.delta', { channel: 'text', text: '字' }),
  )
  const chat = conversation(
    advanceOf([[...chunks, frame('turn.done', { reply: '字'.repeat(500) })]]),
  )
  const observed = vi.fn()
  const stop = watch(chat.entries, observed, { flush: 'sync' })
  await chat.send('性能检查')
  expect(chat.entries.value.at(-1)?.text).toBe('字'.repeat(500))
  expect(observed.mock.calls.length).toBeLessThanOrEqual(4)
  expect(isReactive(chat.entries.value)).toBe(false)
  stop()
})
