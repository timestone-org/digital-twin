/** @fileoverview DtCard 的标题区、角标装饰、页脚与内边距档位契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtCard from '../../src/components/DtCard/DtCard.vue'

/** 验证 DtCard 的结构渲染与档位类名契约。 */
describe('DtCard', () => {
  /** 验证无标题与标题区插槽时不渲染标题区容器。 */
  it('没有标题也没有插槽时不渲染空的标题区', () => {
    const wrapper = mount(DtCard, { slots: { default: '正文' } })
    expect(wrapper.find('.dt-card__hd').exists()).toBe(false)
  })

  /** 验证标题与副标题文本正常渲染。 */
  it('标题与副标题都渲染出来', () => {
    const wrapper = mount(DtCard, {
      props: { title: '我的权限', subtitle: '共 3 条' },
    })
    expect(wrapper.find('.dt-card__title').text()).toContain('我的权限')
    expect(wrapper.find('.dt-card__subtitle').text()).toBe('共 3 条')
  })

  /** 验证 actions 插槽渲染在标题操作区。 */
  it('actions 插槽渲染在标题区右侧', () => {
    const wrapper = mount(DtCard, {
      props: { title: '标题' },
      slots: { actions: '<button>改</button>' },
    })
    expect(wrapper.find('.dt-card__actions button').exists()).toBe(true)
  })

  /** 验证启用 corners 时渲染四个装饰角标。 */
  it('corners 给的是四个角，不是两个', () => {
    const wrapper = mount(DtCard, { props: { corners: true } })
    expect(wrapper.findAll('.dt-card__corner')).toHaveLength(4)
  })

  /** 验证装饰角标对辅助技术隐藏。 */
  it('角标对读屏隐藏——它是装饰', () => {
    const wrapper = mount(DtCard, { props: { corners: true } })
    expect(wrapper.find('.dt-card__corner').attributes('aria-hidden')).toBe(
      'true',
    )
  })

  /** 验证默认不渲染角标元素。 */
  it('默认不给角标：密集列表里逐张都点会太吵', () => {
    expect(mount(DtCard).find('.dt-card__corner').exists()).toBe(false)
  })

  /** 验证 footer 插槽渲染在页脚区。 */
  it('footer 插槽渲染在正文之后', () => {
    const wrapper = mount(DtCard, { slots: { footer: '<span>脚注</span>' } })
    expect(wrapper.find('.dt-card__ft').text()).toBe('脚注')
  })

  /** 验证未提供 footer 插槽时不渲染页脚容器。 */
  it('没给 footer 插槽时不留一个空的页脚', () => {
    expect(mount(DtCard).find('.dt-card__ft').exists()).toBe(false)
  })

  /** 验证内边距档位属性映射到对应类名。 */
  it('内边距档位落到类名上', () => {
    const wrapper = mount(DtCard, { props: { padding: 'none' } })
    expect(wrapper.classes()).toContain('dt-card--pad-none')
  })
})
