/**
 * @fileoverview 知识检索面板的初始引导、等待状态与检索事件测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import KnowledgeSearchPanel from '@/pages/Knowledge/components/KnowledgeSearchPanel.vue'

// 知识检索面板测试用默认属性
const PROPS = {
  query: '设备',
  searched: '',
  result: null,
  isSearching: false,
  rerank: null,
}

/** 知识检索面板交互与状态相关测试。 */
describe('知识检索场景', () => {
  /** 验证初始状态下引导用户输入检索词而非显示未命中。 */
  it('初始状态引导提问，不显示未命中', () => {
    const wrapper = mount(KnowledgeSearchPanel, { props: PROPS })
    expect(wrapper.text()).toContain('请输入检索内容')
    expect(wrapper.text()).not.toContain('当前知识库未找到匹配内容')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  /** 验证检索进行中展示等待状态且不误显示历史空结果。 */
  it('检索期间不将上次空结果当成此次结果', async () => {
    const wrapper = mount(KnowledgeSearchPanel, {
      props: {
        ...PROPS,
        isSearching: true,
        result: {
          hits: [],
          note: '',
          strategy: 'hybrid',
          rounds: 1,
          is_complete: true,
        },
      },
    })
    expect(wrapper.get('[role="status"]').text()).toContain('正在查找相关资料')
    expect(wrapper.text()).not.toContain('当前知识库未找到匹配内容')
    await wrapper.setProps({ isSearching: false })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('当前知识库未找到匹配内容')
  })

  /** 验证输入检索词并按回车键可更新输入并触发检索事件。 */
  it('输入新问题后可用回车触发检索', async () => {
    const wrapper = mount(KnowledgeSearchPanel, { props: PROPS })
    await wrapper.get('input').setValue('二月能耗')
    expect(wrapper.emitted('update:query')).toEqual([['二月能耗']])
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('search')).toEqual([[]])
  })

  /** 验证点击检索按钮会触发检索事件。 */
  it('检索按钮继续发出原有事件', async () => {
    const wrapper = mount(KnowledgeSearchPanel, { props: PROPS })
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('search')).toEqual([[]])
  })
})
