/**
 * @fileoverview 校验标注层组件的绘制顺序、空列表渲染、viewBox 尺寸同步与异常尺寸保护以及交互与无障碍属性。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { normalizeMarks } from '../../src/normalizeMarks'
import Twin2dMarkLayer from '../../src/render/Twin2dMarkLayer.vue'

// 测试用归一化标注列表
const MARKS = normalizeMarks([
  { id: 'm1', kind: 'rect', x: 10, y: 10, w: 100, h: 50 },
  { id: 'm2', kind: 'line', x: 0, y: 0, x2: 80, y2: 40 },
])

/**
 * 挂载标注层组件。
 * @param width 画布宽度
 * @param height 画布高度
 * @param marks 标注列表
 */
function render(width = 400, height = 200, marks = MARKS) {
  return mount(Twin2dMarkLayer, { props: { marks, width, height } })
}

/** 验证标注层组件的渲染顺序、空状态、画布尺寸与无障碍属性。 */
describe('标注层', () => {
  /** 验证标注元素按输入数组顺序渲染。 */
  it('逐条画出形状，文档序即绘制序', () => {
    const wrapper = render()

    expect(
      wrapper.findAll('[data-test="mark"]').map((n) => n.attributes('data-id')),
    ).toEqual(['m1', 'm2'])
    wrapper.unmount()
  })

  /** 验证无标注时仍保留空 SVG 层容器。 */
  it('一条标注都没有时层还在，只是空的', () => {
    const wrapper = render(400, 200, [])
    const root: Element = wrapper.element

    expect(root.tagName.toLowerCase()).toBe('svg')
    expect(wrapper.findAll('[data-test="mark"]')).toHaveLength(0)
    wrapper.unmount()
  })

  /** 验证 SVG viewBox 与宽高属性随画布尺寸更新。 */
  it('viewBox 与宽高跟着画布走', () => {
    const wrapper = render(640, 360)

    expect(wrapper.attributes('viewBox')).toBe('0 0 640 360')
    expect([wrapper.attributes('width'), wrapper.attributes('height')]).toEqual(
      ['640', '360'],
    )
    wrapper.unmount()
  })

  /** 验证非正数画布尺寸时 viewBox 回退为最小正尺寸。 */
  it('画布尺寸不是正数时 viewBox 退到 1，而不是塌成零', () => {
    const wrapper = render(0, Number.NaN)

    expect(wrapper.attributes('viewBox')).toBe('0 0 1 1')
    wrapper.unmount()
  })

  /** 验证标注层挂载穿透类名并设置 aria-hidden 属性。 */
  it('整层挂着不吃指针的那个类，且不进无障碍树', () => {
    const wrapper = render()

    expect(wrapper.classes()).toContain('t2-marks')
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    wrapper.unmount()
  })
})
