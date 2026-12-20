/** @fileoverview 提问队列的展示、应答、取消与清理契约测试。 */
import { afterEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import type { AssistantAskRequest } from '@dt/contracts'

import { __resetAskHandler, askUser } from '@/features/ai/askBridge'
import { __resetAskIds, createAskQueue } from '@/features/ai/askQueue'
import {
  emptyLog,
  __resetEntryIds,
  type ConversationLog,
} from '@/features/ai/conversationLog'

// 测试用提问请求样例
const REQUEST: AssistantAskRequest = {
  question: '这一格的值从哪来？',
  options: [
    { value: 'opcua', label: '实时点位' },
    { value: 'dataset', label: '台账列' },
  ],
  allow_multiple: false,
  allow_free_text: false,
  free_text_label: null,
}

/** 创建提问队列测试夹具。 */
function bench() {
  const log = ref<ConversationLog>(emptyLog())
  const isAsking = ref(false)
  const queue = createAskQueue({
    edit: (next) => {
      log.value = next(log.value)
    },
    isAsking,
  })
  return { log, isAsking, queue }
}

afterEach(() => {
  __resetAskHandler()
  __resetAskIds()
  __resetEntryIds()
})

/** 提问队列行为测试。 */
describe('提问队列', () => {
  /** 验证发起提问时插入条目并锁定输入状态。 */
  it('问一句就在时间线上摆一条，并把输入框锁上', async () => {
    const { log, isAsking } = bench()
    void askUser(REQUEST)
    await Promise.resolve()

    const entry = log.value.entries.at(-1)
    expect(entry?.role).toBe('ask')
    expect(entry?.text).toBe('这一格的值从哪来？')
    expect(entry?.ask?.answer).toBeNull()
    expect(isAsking.value).toBe(true)
  })

  /** 验证用户应答后兑现结果并写回条目。 */
  it('用户点了才 resolve，答案落回那一条上', async () => {
    const { log, isAsking, queue } = bench()
    const pending = askUser(REQUEST)
    await Promise.resolve()

    const id = log.value.entries.at(-1)?.id ?? ''
    queue.answer(id, {
      picked: ['opcua'],
      free_text: null,
      is_cancelled: false,
    })

    await expect(pending).resolves.toEqual({
      picked: ['opcua'],
      free_text: null,
      is_cancelled: false,
    })
    expect(log.value.entries.at(-1)?.ask?.answer?.picked).toEqual(['opcua'])
    expect(isAsking.value).toBe(false)
  })

  /** 验证批量取消时将挂起提问结算为已取消。 */
  it('掐掉时挂着的提问被结成取消，回合接着往下走', async () => {
    const { log, isAsking, queue } = bench()
    const pending = askUser(REQUEST)
    await Promise.resolve()

    queue.cancelAll()

    await expect(pending).resolves.toEqual({
      picked: [],
      free_text: null,
      is_cancelled: true,
    })
    expect(log.value.entries.at(-1)?.ask?.answer?.is_cancelled).toBe(true)
    expect(isAsking.value).toBe(false)
  })

  /** 验证多条挂起提问会被一并取消。 */
  it('两条一起挂着时一并结掉', async () => {
    const { isAsking, queue } = bench()
    const first = askUser(REQUEST)
    const second = askUser(REQUEST)
    await Promise.resolve()

    queue.cancelAll()

    await expect(first).resolves.toMatchObject({ is_cancelled: true })
    await expect(second).resolves.toMatchObject({ is_cancelled: true })
    expect(isAsking.value).toBe(false)
  })

  /** 验证已应答的提问不会因重复应答或取消被覆盖。 */
  it('答过的再答一次不算数：结掉与点击同时到时只收得下第一条', async () => {
    const { log, queue } = bench()
    const pending = askUser(REQUEST)
    await Promise.resolve()
    const id = log.value.entries.at(-1)?.id ?? ''

    queue.answer(id, {
      picked: ['opcua'],
      free_text: null,
      is_cancelled: false,
    })
    queue.cancelAll()

    await expect(pending).resolves.toMatchObject({ is_cancelled: false })
    expect(log.value.entries.at(-1)?.ask?.answer?.is_cancelled).toBe(false)
  })

  /** 验证未知提问编号被安全忽略。 */
  it('认不出的 id 一律忽略：回放出来的卡片没有人在等', async () => {
    const { log, queue } = bench()
    void askUser(REQUEST)
    await Promise.resolve()

    expect(() =>
      queue.answer('a-nope', {
        picked: [],
        free_text: null,
        is_cancelled: true,
      }),
    ).not.toThrow()
    expect(log.value.entries.at(-1)?.ask?.answer).toBeNull()
  })

  /** 验证卸载处理器后发起提问返回取消结果。 */
  it('撤掉处理器之后没人接，问一句直接回取消', async () => {
    const { queue } = bench()
    queue.detach()
    await expect(askUser(REQUEST)).resolves.toMatchObject({
      is_cancelled: true,
    })
  })

  /** 验证提问条目编号具有独立前缀。 */
  it('提问的 id 与时间线自己的 id 撞不到一起', async () => {
    const { log } = bench()
    void askUser(REQUEST)
    await Promise.resolve()
    expect(log.value.entries.at(-1)?.id).toMatch(/^a\d+$/)
  })
})
