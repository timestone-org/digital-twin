/** @fileoverview DtEmpty 的块级与行内档位渲染契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtEmpty from '../../src/components/DtEmpty/DtEmpty.vue'

/** 验证块级默认档位的图标、文案与插槽契约。 */
describe('block 档（缺省）', () => {
  /** 验证缺省渲染默认图标与暂无数据文案。 */
  it('缺省渲染 alert-circle 26px 图标与「暂无数据」', () => {
    const wrapper = mount(DtEmpty)
    const svg = wrapper.find('svg')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('width')).toBe('26')
    expect(wrapper.find('.dt-empty__title').text()).toBe('暂无数据')
    expect(wrapper.classes()).not.toContain('dt-empty--inline')
  })

  /** 验证显式图标覆盖默认图标且保持尺寸。 */
  it('显式 icon 盖过缺省的 alert-circle，尺寸仍是 26px', () => {
    const withIcon = mount(DtEmpty, { props: { icon: 'layers' } })
    const fallback = mount(DtEmpty)
    expect(withIcon.find('svg').attributes('width')).toBe('26')
    expect(withIcon.find('svg').html()).not.toBe(fallback.find('svg').html())
  })

  /** 验证标题与提示原样渲染且不截断宽字符。 */
  it('title 与 hint 都渲染原文案，宽字符不截断', () => {
    const wrapper = mount(DtEmpty, {
      props: { title: '还没有可用事件 🈳', hint: '抽取完成后这里会有内容。' },
    })
    expect(wrapper.find('.dt-empty__title').text()).toBe('还没有可用事件 🈳')
    expect(wrapper.find('.dt-empty__hint').text()).toBe(
      '抽取完成后这里会有内容。',
    )
  })

  /** 验证未传提示时不渲染提示节点。 */
  it('不传 hint 就没有 hint 节点，不留空行', () => {
    const wrapper = mount(DtEmpty)
    expect(wrapper.find('.dt-empty__hint').exists()).toBe(false)
  })

  /** 验证默认插槽内容透传渲染。 */
  it('默认插槽透传，可以塞一颗行动按钮', () => {
    const wrapper = mount(DtEmpty, { slots: { default: '<b class="cta" />' } })
    expect(wrapper.find('.cta').exists()).toBe(true)
  })
})

/** 验证行内档位的修饰类、图标与提示契约。 */
describe('inline 档', () => {
  /** 验证行内尺寸应用对应修饰类。 */
  it('size=inline 落行内修饰类', () => {
    const wrapper = mount(DtEmpty, { props: { size: 'inline' } })
    expect(wrapper.classes()).toContain('dt-empty--inline')
  })

  /** 验证行内档位未传图标时不渲染图标。 */
  it('icon 不显式传入就不渲染图标——单行空态不给缺省图', () => {
    const wrapper = mount(DtEmpty, {
      props: { size: 'inline', title: '还没有字段' },
    })
    expect(wrapper.find('svg').exists()).toBe(false)
    expect(wrapper.find('.dt-empty__title').text()).toBe('还没有字段')
  })

  /** 验证行内档位显式传入图标时按 12px 渲染。 */
  it('icon 显式传入才渲染，且压到 12px', () => {
    const wrapper = mount(DtEmpty, {
      props: { size: 'inline', icon: 'search' },
    })
    const svg = wrapper.find('svg')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('width')).toBe('12')
  })

  /** 验证行内档位原样渲染提示文案。 */
  it('inline 也渲染 hint，原文案一字不动', () => {
    const wrapper = mount(DtEmpty, {
      props: { size: 'inline', title: '没有匹配的图标名', hint: '换个词试试' },
    })
    expect(wrapper.find('.dt-empty__hint').text()).toBe('换个词试试')
  })
})
