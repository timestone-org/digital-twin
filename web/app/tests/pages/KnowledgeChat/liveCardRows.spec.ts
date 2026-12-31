/**
 * @fileoverview 知识库对话中多点位实时卡片的同轮归组与上限控制测试。
 */
import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import type { KnowledgeConversation } from '@/composables/useKnowledgeConversation'
import ChatPanel from '@/pages/KnowledgeChat/components/ChatPanel.vue'
import ChatLivePoint from '@/pages/KnowledgeChat/components/ChatLivePoint.vue'
import type { ChatEntry } from '@/features/ai/conversationLog'
import { liveCardRows } from '@/pages/KnowledgeChat/scripts/liveCardRows'
import { LIVE_POINT } from '@/testing/knowledgeLive'

/**
 * 构造示例实时点位卡片记录。
 * @param id 记录标识
 * @param state 步骤执行状态
 */
function card(id: string, state = 'succeeded'): ChatEntry {
  return {
    id,
    role: 'step',
    text: '',
    step: {
      kind: 'tool',
      name: 'collect.watch_point',
      state,
      title: '',
      error: null,
      output: JSON.stringify({
        ...LIVE_POINT,
        node_key: `${LIVE_POINT.node_key}${id}`,
      }),
    },
  }
}

/** 验证同一轮内的多个点位卡片跨越中间推理步骤归入同一行。 */
it('groups all selected points in one row across model steps', () => {
  const model: ChatEntry = {
    id: 'model',
    role: 'reasoning',
    text: '打开其它点位',
  }
  const result = liveCardRows([card('a'), model, card('b'), card('c')])
  expect(result.entries.map((one) => one.id)).toEqual(['a', 'model'])
  expect(result.rows.get('a')?.map((one) => one.id)).toEqual(['a', 'b', 'c'])
})

/** 验证每轮用户发言开启新的卡片行并保留失败步骤记录。 */
it('starts a separate row for each user turn and retains failures', () => {
  const user: ChatEntry = { id: 'user', role: 'user', text: '另一个设备' }
  const result = liveCardRows([
    card('a'),
    user,
    card('b'),
    card('failed', 'failed'),
  ])
  expect([...result.rows.keys()]).toEqual(['a', 'b'])
  expect(result.entries.map((one) => one.id)).toEqual([
    'a',
    'user',
    'b',
    'failed',
  ])
})

/** 验证新增点位卡片时保持首行标识不变。 */
it('keeps the first row identity when another selected point arrives', () => {
  const before = liveCardRows([card('a')])
  const after = liveCardRows([card('a'), card('b')])
  expect([...before.rows.keys()]).toEqual([...after.rows.keys()])
  expect(liveCardRows([]).entries).toEqual([])
})

/** 验证卡片同行渲染且默认仅激活最新的二十张卡片。 */
it('renders a single row with independent cards and enables only the newest twenty', async () => {
  const entries = ref<readonly ChatEntry[]>([card('a'), card('b')])
  const chat: KnowledgeConversation = {
    entries,
    isRunning: ref(false),
    isAsking: ref(false),
    send: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    restore: vi.fn(),
    answerAsk: vi.fn(),
    note: vi.fn(),
  }
  const wrapper = mount(ChatPanel, {
    props: {
      chat,
      title: null,
      starters: [],
      speechEnabled: false,
      bases: [],
      scope: null,
    },
    global: { stubs: { ChatLivePoint: true, KnowledgeChatComposer: true } },
  })
  expect(wrapper.findAll('.chat-panel__cards')).toHaveLength(1)
  expect(wrapper.findAllComponents(ChatLivePoint)).toHaveLength(2)
  entries.value = Array.from({ length: 21 }, (_, index) => card(String(index)))
  await flushPromises()
  const cards = wrapper.findAllComponents(ChatLivePoint)
  expect(cards).toHaveLength(21)
  expect(cards[0]?.props('enabled')).toBe(false)
  expect(cards.slice(1).every((one) => one.props('enabled'))).toBe(true)
  expect(wrapper.findAll('.chat-panel__cards')).toHaveLength(1)
  wrapper.unmount()
})

/** 验证自定义激活上限生效且传入零时回退为默认值。 */
it('applies configured liveCardLimit and falls back to default when zero', async () => {
  const entries = ref<readonly ChatEntry[]>([
    card('a'),
    card('b'),
    card('c'),
    card('d'),
  ])
  const chat: KnowledgeConversation = {
    entries,
    isRunning: ref(false),
    isAsking: ref(false),
    send: vi.fn(),
    stop: vi.fn(),
    clear: vi.fn(),
    restore: vi.fn(),
    answerAsk: vi.fn(),
    note: vi.fn(),
  }
  const wrapper = mount(ChatPanel, {
    props: {
      chat,
      title: null,
      starters: [],
      speechEnabled: false,
      liveCardLimit: 2,
      bases: [],
      scope: null,
    },
    global: { stubs: { ChatLivePoint: true, KnowledgeChatComposer: true } },
  })
  const customCards = wrapper.findAllComponents(ChatLivePoint)
  expect(customCards.map((one) => one.props('enabled'))).toEqual([
    false,
    false,
    true,
    true,
  ])
  expect(customCards[0]?.props('limit')).toBe(2)

  entries.value = Array.from({ length: 21 }, (_, index) => card(String(index)))
  await wrapper.setProps({ liveCardLimit: 0 })
  await flushPromises()
  const fallbackCards = wrapper.findAllComponents(ChatLivePoint)
  expect(fallbackCards[0]?.props('enabled')).toBe(false)
  expect(fallbackCards[0]?.props('limit')).toBe(20)
  expect(fallbackCards.slice(1).every((one) => one.props('enabled'))).toBe(true)
  wrapper.unmount()
})
