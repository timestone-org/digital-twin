/** @fileoverview DtCursorPager 游标分页器的信息展示、边界禁用与翻页事件契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtCursorPager from '../../src/components/DtCursorPager/DtCursorPager.vue'

/** DtCursorPager 组件属性类型。 */
type PagerProps = InstanceType<typeof DtCursorPager>['$props']

/**
 * 挂载 DtCursorPager 组件供断言使用。
 * @param props 可选的组件属性覆写
 */
function mountPager(props: Partial<PagerProps> = {}) {
  return mount(DtCursorPager, {
    props: {
      page: 1,
      count: 20,
      hasPrev: false,
      hasNext: true,
      ...props,
    },
  })
}

/**
 * 提取上一页与下一页按钮元素。
 * @param wrapper 已挂载的分页器包装器
 */
function buttons(
  wrapper: ReturnType<typeof mountPager>,
): Record<string, HTMLButtonElement | undefined> {
  const found = wrapper.findAll('button')
  return {
    prev: found[0]?.element,
    next: found[1]?.element,
  }
}

/** 验证游标分页器的语义标签、信息文本、禁用状态与翻页事件。 */
describe('DtCursorPager', () => {
  /** 验证组件渲染为带有可读名称的导航地标。 */
  it('是一条有名字的导航，读屏说得清这是翻页', () => {
    const wrapper = mountPager({ ariaLabel: '事件翻页' })
    expect(wrapper.attributes('aria-label')).toBe('事件翻页')
    expect(wrapper.find('nav').exists()).toBe(true)
  })

  /** 验证仅展示页序与本页条数而不包含总页数文案。 */
  it('只报页序与本页条数，不谎报总页数', () => {
    const text = mountPager({ page: 3, count: 12 }).text()
    expect(text).toContain('第 3 页')
    expect(text).toContain('本页 12 条')
    expect(text).not.toContain('共')
    expect(text).not.toContain('/')
  })

  /** 验证无上一页时仅禁用上一页按钮。 */
  it('第一页上「上一页」禁用，翻不出界', () => {
    const wrapper = mountPager({ hasPrev: false })
    expect(buttons(wrapper).prev?.disabled).toBe(true)
    expect(buttons(wrapper).next?.disabled).toBe(false)
  })

  /** 验证无下一页时禁用下一页按钮。 */
  it('没有下一页时「下一页」禁用', () => {
    const wrapper = mountPager({ hasPrev: true, hasNext: false })
    expect(buttons(wrapper).next?.disabled).toBe(true)
  })

  /** 验证加载状态下禁用全部翻页按钮。 */
  it('取数中两颗都禁用——连点会一路翻过头', () => {
    const wrapper = mountPager({ hasPrev: true, hasNext: true, loading: true })
    expect(buttons(wrapper).prev?.disabled).toBe(true)
    expect(buttons(wrapper).next?.disabled).toBe(true)
  })

  /** 验证点击上一页与下一页按钮分别发出对应事件。 */
  it('点两颗各抛各的事件', async () => {
    const wrapper = mountPager({ hasPrev: true, hasNext: true })
    const found = wrapper.findAll('button')
    await found[0]?.trigger('click')
    await found[1]?.trigger('click')
    expect(wrapper.emitted('prev')).toHaveLength(1)
    expect(wrapper.emitted('next')).toHaveLength(1)
  })
})
