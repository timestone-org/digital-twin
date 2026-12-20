/**
 * @fileoverview 知识库对话欢迎区快捷问题与时间线空态插槽测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import KnowledgeWelcome from '@/pages/KnowledgeChat/components/KnowledgeWelcome.vue'
import AiTimeline from '@/components/ai/AiTimeline.vue'

/** 验证点击快捷问题时携带完整文本触发事件。 */
it('快捷问题保持完整文本并发出一次事件', async () => {
  const wrapper = mount(KnowledgeWelcome, {
    props: { starters: ['查看设备温度'] },
  })
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('starter')).toEqual([['查看设备温度']])
  expect(wrapper.get('img').attributes('alt')).toBe('')
})

/** 时间线欢迎插槽相关测试。 */
describe('时间线欢迎插槽', () => {
  /** 验证自定义空态仅在消息列表为空时显示。 */
  it('定制空态只在没有消息时出现', async () => {
    const wrapper = mount(AiTimeline, {
      props: { entries: [] },
      slots: { empty: '<p>定制欢迎</p>' },
    })
    expect(wrapper.text()).toContain('定制欢迎')
    expect(wrapper.text()).not.toContain('请输入问题或操作需求')
    await wrapper.setProps({
      entries: [{ id: 'user-1', role: 'user', text: '你好' }],
    })
    expect(wrapper.text()).not.toContain('定制欢迎')
    expect(wrapper.text()).toContain('你好')
  })

  /** 验证未提供自定义插槽时保留默认空态提示。 */
  it('其他助手保留默认空态', () => {
    const wrapper = mount(AiTimeline, { props: { entries: [] } })
    expect(wrapper.text()).toContain('请输入问题或操作需求')
  })
})
