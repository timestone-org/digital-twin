/**
 * @fileoverview 知识库对话欢迎区快捷问题、矮视口紧凑排版与时间线空态插槽测试。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

/** 验证欢迎区在 720p 矮桌面视口下采用横向紧凑头图与压缩卡片高度，避免裁切快捷提问和能力标签。 */
it('矮桌面视口切换为横向紧凑头图并收紧卡片高度', () => {
  const wrapper = mount(KnowledgeWelcome, {
    props: { starters: ['问题一', '问题二', '问题三', '问题四'] },
  })
  expect(wrapper.find('.knowledge-welcome__hero').exists()).toBe(true)
  expect(wrapper.find('.knowledge-welcome__intro').exists()).toBe(true)

  const source = readFileSync(
    join(
      process.cwd(),
      'app',
      'src',
      'pages',
      'KnowledgeChat',
      'components',
      'KnowledgeWelcome.vue',
    ),
    'utf8',
  )
  const shortViewportBlock =
    /@media\s*\(min-width:\s*641px\)\s*and\s*\(max-height:\s*800px\)\s*\{([\s\S]*?)\n\}/.exec(
      source,
    )?.[1] ?? ''
  expect(shortViewportBlock).toContain('.knowledge-welcome__hero')
  expect(shortViewportBlock).toContain('flex-direction: row')
  expect(shortViewportBlock).toContain('width: 5.5rem')
  expect(shortViewportBlock).toContain('min-height: 3rem')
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
