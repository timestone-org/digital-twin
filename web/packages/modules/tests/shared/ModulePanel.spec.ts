/** @fileoverview 验证模块卡片骨架组件的标题栏显隐与默认插槽渲染契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ModulePanel from '../../src/shared/ModulePanel.vue'

const BODY = '<div class="content">今日发电量</div>' // 测试用默认插槽内容

/** 验证卡片骨架的结构与插槽行为。 */
describe('卡片骨架', () => {
  /** 验证传入标题时渲染标题栏与默认插槽内容。 */
  it('有标题时画标题栏，内容落在主体里', () => {
    const wrapper = mount(ModulePanel, {
      props: { title: '能耗总览' },
      slots: { default: BODY },
    })

    expect(wrapper.get('.module-title-bar__text').text()).toBe('能耗总览')
    expect(wrapper.get('.module-panel__body .content').text()).toBe(
      '今日发电量',
    )
  })

  /** 验证未传标题时隐藏标题栏并保留主体内容。 */
  it('标题留空时不画标题栏，主体照常渲染', () => {
    const wrapper = mount(ModulePanel, { slots: { default: BODY } })

    expect(wrapper.find('.module-title-bar').exists()).toBe(false)
    expect(wrapper.find('.module-panel__body .content').exists()).toBe(true)
  })

  /** 验证纯空白标题按无标题处理。 */
  it('纯空白标题按没有标题算', () => {
    const wrapper = mount(ModulePanel, { props: { title: '   ' } })

    expect(wrapper.find('.module-title-bar').exists()).toBe(false)
  })
})
