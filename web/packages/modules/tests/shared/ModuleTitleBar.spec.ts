/** @fileoverview 验证模块标题栏的标题显隐、装饰带顺序与右侧插槽渲染契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ModuleTitleBar from '../../src/shared/ModuleTitleBar.vue'

/** 验证标题文字与竖条的渲染规则。 */
describe('标题头的文字', () => {
  /** 验证有标题时渲染竖条与标题文字。 */
  it('有标题时画竖条与文字', () => {
    const wrapper = mount(ModuleTitleBar, { props: { title: '能耗总览' } })

    expect(wrapper.get('.module-title-bar__text').text()).toBe('能耗总览')
    expect(wrapper.find('.panel-bar').exists()).toBe(true)
  })

  /** 验证标题展示前去除首尾空白。 */
  it('标题去首尾空白后再显示', () => {
    const wrapper = mount(ModuleTitleBar, { props: { title: '  能耗总览 ' } })

    expect(wrapper.get('.module-title-bar__text').text()).toBe('能耗总览')
  })

  /** 验证无标题时隐藏竖条与标题文字。 */
  it('没有标题时竖条与文字都不画', () => {
    const wrapper = mount(ModuleTitleBar)

    expect(wrapper.find('.module-title-bar__text').exists()).toBe(false)
    expect(wrapper.find('.panel-bar').exists()).toBe(false)
  })

  /** 验证空字符串与纯空白标题均按无标题处理。 */
  it('空标题与纯空白标题一视同仁', () => {
    for (const title of ['', '   ']) {
      const wrapper = mount(ModuleTitleBar, { props: { title } })

      expect(wrapper.find('.panel-bar').exists()).toBe(false)
    }
  })
})

/** 验证标题栏装饰带与右侧插槽的布局契约。 */
describe('标题头的两侧', () => {
  /** 验证无标题时仍保留容器以承载右侧插槽。 */
  it('没有标题时整条仍在，用来承载右侧插槽', () => {
    const wrapper = mount(ModuleTitleBar, {
      slots: { extra: '<button class="seg">2D</button>' },
    })

    expect(wrapper.find('.module-title-bar').exists()).toBe(true)
    expect(wrapper.get('.module-title-bar__extra .seg').text()).toBe('2D')
  })

  /** 验证未传右侧插槽时不渲染插槽容器。 */
  it('没传右侧插槽时不留空容器', () => {
    const wrapper = mount(ModuleTitleBar, { props: { title: '能耗总览' } })

    expect(wrapper.find('.module-title-bar__extra').exists()).toBe(false)
  })

  /** 验证装饰带位于右侧插槽之前并对读屏隐藏。 */
  it('装饰带排在右侧插槽之前，且读屏跳过', () => {
    const wrapper = mount(ModuleTitleBar, {
      props: { title: '能耗总览' },
      slots: { extra: '<button class="seg">2D</button>' },
    })
    const classes = wrapper
      .findAll('.module-title-bar > *')
      .map((node) => node.classes()[0])

    expect(classes).toEqual([
      'panel-bar',
      'module-title-bar__text',
      'module-title-bar__rule',
      'module-title-bar__extra',
    ])
    expect(
      wrapper.get('.module-title-bar__rule').attributes('aria-hidden'),
    ).toBe('true')
  })
})
