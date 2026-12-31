/**
 * @fileoverview 验证信息流单行组件的字段渲染、显隐开关、截断提示、样式类与点击冒泡契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { FeedRowView } from '../../../src/modules/info-feed/feed'
import FeedRow from '../../../src/modules/info-feed/FeedRow.vue'
import {
  readFeedLook,
  type FeedLook,
} from '../../../src/modules/info-feed/look'

/**
 * 构造用于测试的信息流行视图对象。
 * @param over 需要覆盖的行属性
 */
function row(over: Partial<FeedRowView> = {}): FeedRowView {
  return {
    key: '0|danger|暴雨红色预警',
    index: 0,
    level: 'danger',
    label: '危险',
    text: '暴雨红色预警',
    pickValue: '暴雨红色预警',
    time: '10:24',
    rank: 4,
    vars: { '--if-level-color': 'var(--state-danger)' },
    issue: null,
    ...over,
  }
}

/**
 * 读取指定配置对应的信息流外观模型。
 * @param config 覆盖配置项
 */
function look(config: Record<string, unknown> = {}): FeedLook {
  return readFeedLook(config)
}

/**
 * 挂载信息流单行组件。
 * @param source 行视图数据
 * @param shape 外观模型配置
 */
function render(source: FeedRowView, shape: FeedLook) {
  return mount(FeedRow, { props: { row: source, look: shape } })
}

/** 验证行内圆点、级别、正文与时间的条件渲染。 */
describe('四件按有没有内容画', () => {
  /** 验证字段齐全时渲染全部四个行内元素。 */
  it('齐活的一条画出圆点、级别、正文与时刻四件', () => {
    const wrapper = render(row(), look())

    expect(wrapper.find('.if-dot').exists()).toBe(true)
    expect(wrapper.get('.if-level').text()).toBe('危险')
    expect(wrapper.get('.if-text').text()).toBe('暴雨红色预警')
    expect(wrapper.get('.if-time').text()).toBe('10:24')
  })

  /** 验证级别胶囊与危险呼吸动效可独立切换。 */
  it('级别胶囊和危险呼吸可独立切换，未知级别不会闪动', async () => {
    const wrapper = render(row({ level: 'red' }), look({ levelPill: true }))
    expect(wrapper.classes()).toContain('if--level-pill')
    expect(wrapper.classes()).not.toContain('if--pulse-danger')
    await wrapper.setProps({ look: look({ pulseDanger: true }) })
    expect(wrapper.find('.if--pulse-danger .if-dot--danger').exists()).toBe(
      true,
    )
    await wrapper.setProps({ row: row({ level: 'custom' }) })
    expect(wrapper.find('.if-dot--danger').exists()).toBe(false)
  })

  /** 验证装饰性圆点标记 aria-hidden 属性。 */
  it('圆点是纯装饰，读屏不该把它读成一个字', () => {
    expect(render(row(), look()).get('.if-dot').attributes('aria-hidden')).toBe(
      'true',
    )
  })

  /** 验证级别文字为空时不渲染级别标签。 */
  it('认不出的级别没有文字标记，那一位整件不画', () => {
    const wrapper = render(row({ label: '' }), look())

    expect(wrapper.find('.if-level').exists()).toBe(false)
    expect(wrapper.get('.if-text').text()).toBe('暴雨红色预警')
  })

  /** 验证时间为空时不渲染时间元素。 */
  it('没推时刻的一条不占时刻位', () => {
    expect(
      render(row({ time: '' }), look())
        .find('.if-time')
        .exists(),
    ).toBe(false)
  })

  /** 验证圆点、级别与时间开关分别生效且正文始终保留。 */
  it('三个开关各自关掉自己那一件，正文永远在', () => {
    const wrapper = render(
      row(),
      look({ showDot: false, showLevel: false, showTime: false }),
    )

    expect(wrapper.find('.if-dot').exists()).toBe(false)
    expect(wrapper.find('.if-level').exists()).toBe(false)
    expect(wrapper.find('.if-time').exists()).toBe(false)
    expect(wrapper.get('.if-text').text()).toBe('暴雨红色预警')
  })
})

/** 验证正文节点的原生提示文本契约。 */
describe('正文的完整文本', () => {
  /** 验证有正文时设置 title 属性提供全文提示。 */
  it('长句被截断时靠 title 给全文', () => {
    const wrapper = render(row({ text: '一二三四五六七八九十' }), look())

    expect(wrapper.get('.if-text').attributes('title')).toBe(
      '一二三四五六七八九十',
    )
  })

  /** 验证无有效正文时不设置 title 属性。 */
  it('没有正文的那一条不挂 title——浮出来一个占位符是纯噪音', () => {
    const wrapper = render(row({ text: '—', pickValue: '' }), look())

    expect(wrapper.get('.if-text').attributes('title')).toBeUndefined()
  })
})

/** 验证档位修饰类与逐行颜色变量应用。 */
describe('档位类与逐行变量', () => {
  /** 验证边框样式与时间位置修饰类挂在行节点上。 */
  it('两组档位类都挂在行上，样式表据此换档', () => {
    const wrapper = render(
      row(),
      look({ rowBorderStyle: 'dashed', timePlace: 'left' }),
    )
    const classes = wrapper.get('.if-row').classes()

    expect(classes).toContain('if--border-dashed')
    expect(classes).toContain('if--time-left')
  })

  /** 验证存在颜色变量时写入 style 而空映射时不写 style。 */
  it('级别色摊成行内变量，认不出的级别一个键都不写', () => {
    expect(render(row(), look()).get('.if-row').attributes('style')).toContain(
      '--if-level-color: var(--state-danger)',
    )
    expect(
      render(row({ vars: {} }), look())
        .get('.if-row')
        .attributes('style'),
    ).toBeUndefined()
  })
})

/** 验证单行点击事件载荷与冒泡控制。 */
describe('点一条', () => {
  /** 验证点击时上抛原始正文而非占位文本。 */
  it('上抛的是原始正文，不是屏上的占位符', async () => {
    const wrapper = render(row({ text: '—', pickValue: '阵风 8 级' }), look())
    await wrapper.get('.if-row').trigger('click')

    expect(wrapper.emitted('pick')).toEqual([['阵风 8 级']])
  })

  /** 验证有正文行阻止冒泡而无正文行放行冒泡。 */
  it('有正文的一条吞冒泡，没正文的放它上去让整块兜底', async () => {
    const spy = vi.fn()
    document.body.addEventListener('click', spy)

    const picked = mount(FeedRow, {
      attachTo: document.body,
      props: { row: row(), look: look() },
    })
    await picked.get('.if-row').trigger('click')
    expect(spy).not.toHaveBeenCalled()
    expect(picked.emitted('pick')).toEqual([['暴雨红色预警']])
    picked.unmount()

    const plain = mount(FeedRow, {
      attachTo: document.body,
      props: { row: row({ pickValue: '' }), look: look() },
    })
    await plain.get('.if-row').trigger('click')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(plain.emitted('pick')).toBeUndefined()
    plain.unmount()

    document.body.removeEventListener('click', spy)
  })
})
