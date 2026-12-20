/**
 * @fileoverview 助手时间线组件测试：验证工具调用标记过滤、回答正文复制与回到底部交互。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import AiTimeline from '@/components/ai/AiTimeline.vue'
import type { ChatEntry } from '@/features/ai/conversationLog'

// 含工具调用标记的测试文本
const WRITTEN = [
  '先看看原文。',
  '<tool_call>',
  '<function=kb.read_chunk>',
  '<parameter=chunk_id>01a069c3</parameter>',
  '</function>',
  '</tool_call>',
].join('\n')

/**
 * 挂载展示指定条目列表的时间线组件。
 * @param entries 对话条目列表
 */
function timelineOf(entries: ChatEntry[]) {
  return mount(AiTimeline, { props: { entries } })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证工具调用标记不会直接展示在时间线中。 */
describe('工具调用块不上屏', () => {
  /** 验证助手回复只保留正文并过滤工具调用标记。 */
  it('助手那一条只留人话', () => {
    const wrapper = timelineOf([{ id: 'e1', role: 'assistant', text: WRITTEN }])

    expect(wrapper.text()).toContain('先看看原文。')
    expect(wrapper.text()).not.toContain('<tool_call>')
    expect(wrapper.text()).not.toContain('kb.read_chunk')
  })

  /** 验证思考条目同样过滤工具调用标记。 */
  it('思考那一路也一样——服务端从不捡它，只能在这里挡', () => {
    const wrapper = timelineOf([{ id: 'e1', role: 'reasoning', text: WRITTEN }])

    expect(wrapper.text()).not.toContain('<tool_call>')
  })

  /** 验证条目仅包含工具调用标记时不渲染空气泡。 */
  it('整条都是块时不占一个空气泡', () => {
    const wrapper = timelineOf([
      { id: 'e1', role: 'assistant', text: '<tool_call>x</tool_call>' },
    ])

    expect(wrapper.find('.ai-said').exists()).toBe(false)
  })

  /** 验证普通回复内容完整保留不被修改。 */
  it('正常那一条一个字都不动', () => {
    const wrapper = timelineOf([
      { id: 'e1', role: 'assistant', text: '上限是 65 ℃。' },
    ])

    expect(wrapper.text()).toContain('上限是 65 ℃。')
  })
})

/** 验证时间线的复制与滚动定位交互。 */
describe('阅读交互增强', () => {
  /** 验证完成后的回答支持复制清洗正文并在定时后恢复按钮状态。 */
  it('助手完成回答后可一键复制清洗正文，并在定时后复位', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const wrapper = timelineOf([{ id: 'e1', role: 'assistant', text: WRITTEN }])
    await wrapper.get('button[aria-label="复制回答"]').trigger('click')
    await flushPromises()

    expect(writeText).toHaveBeenCalledWith('先看看原文。')
    expect(wrapper.find('button[aria-label="已复制回答"]').exists()).toBe(true)

    vi.advanceTimersByTime(1900)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('button[aria-label="复制回答"]').exists()).toBe(true)

    await wrapper.get('button[aria-label="复制回答"]').trigger('click')
    await flushPromises()
    wrapper.unmount()
  })

  /** 验证流式生成过程中不显示复制按钮。 */
  it('流式输出期间不渲染复制按钮', () => {
    const wrapper = timelineOf([
      { id: 'e1', role: 'assistant', text: '生成中', isStreaming: true },
    ])
    expect(wrapper.find('button[aria-label="复制回答"]').exists()).toBe(false)
  })

  /** 验证离开底部后显示回到底部按钮且点击可滚动到底。 */
  it('向上滚动离开底部后出现回到底部按钮，点击滚回最底', async () => {
    const wrapper = timelineOf([
      { id: 'e1', role: 'user', text: '问一句' },
      { id: 'e2', role: 'assistant', text: '答一句' },
    ])
    const scroller = wrapper.get('.ai-stream').element as HTMLElement
    Object.defineProperty(scroller, 'scrollHeight', {
      value: 800,
      configurable: true,
    })
    Object.defineProperty(scroller, 'clientHeight', {
      value: 300,
      configurable: true,
    })
    scroller.scrollTop = 100
    await wrapper.get('.ai-stream').trigger('scroll')

    const jump = wrapper.get('button[aria-label="回到底部"]')
    await jump.trigger('click')
    expect(scroller.scrollTop).toBe(800)
    expect(wrapper.find('button[aria-label="回到底部"]').exists()).toBe(false)
  })
})
