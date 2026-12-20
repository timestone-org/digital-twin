/**
 * @fileoverview 校验画布辅助层中几何浮标读数、定位缩放与框选矩形显隐行为。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { DragReadout } from '@/pages/DashboardEditor/scripts/canvasDrag'
import CanvasGuides from '@/pages/DashboardEditor/components/CanvasGuides.vue'

/**
 * 构造测试用拖拽几何读数对象。
 *
 * @param over 覆盖默认读数字段的对象
 */
function readout(over: Partial<DragReadout> = {}): DragReadout {
  return {
    kind: 'move',
    x: 40,
    y: 20,
    w: 200,
    h: 100,
    left: 40,
    top: 20,
    ...over,
  }
}

/**
 * 挂载画布辅助层组件。
 *
 * @param current 当前拖拽读数
 * @param scale 当前画布缩放倍率
 */
function mountGuides(current: DragReadout | null, scale = 1) {
  return mount(CanvasGuides, {
    props: {
      guides: [],
      marquee: null,
      design: { width: 1920, height: 1080 },
      readout: current,
      scale,
    },
  })
}

/** 拖动几何浮标渲染行为。 */
describe('几何浮标', () => {
  /** 验证移动操作时浮标展示坐标读数。 */
  it('移动显示「x, y」', () => {
    const wrapper = mountGuides(readout())

    expect(wrapper.get('.dt-readout').text()).toBe('40, 20')
  })

  /** 验证缩放操作时浮标展示宽高读数。 */
  it('缩放显示「w × h」', () => {
    const wrapper = mountGuides(readout({ kind: 'resize' }))

    expect(wrapper.get('.dt-readout').text()).toBe('200 × 100')
  })

  /** 验证浮标显示前将小数坐标四舍五入取整。 */
  it('读数取整——拖动折算出的小数不进浮标', () => {
    const wrapper = mountGuides(readout({ x: 39.6, y: 20.4 }))

    expect(wrapper.get('.dt-readout').text()).toBe('40, 20')
  })

  /** 验证浮标按锚点定位并随画布倍率反缩放显示。 */
  it('挂在锚点位置并按倍率反缩放、上移一个自身高度加 4px', () => {
    const style = mountGuides(readout({ left: 300, top: 150 }), 2)
      .get('.dt-readout')
      .attributes('style')

    expect(style).toContain('left: 300px')
    expect(style).toContain('top: 150px')
    expect(style).toContain('scale(0.5) translate(0, calc(-100% - 4px))')
  })

  /** 验证画布倍率为 0 时反缩放安全兜底为 1。 */
  it('倍率异常（0）时按 1 兜底，不产生 Infinity', () => {
    const style = mountGuides(readout(), 0)
      .get('.dt-readout')
      .attributes('style')

    expect(style).toContain('scale(1)')
  })

  /** 验证未处于拖拽状态时不渲染几何浮标。 */
  it('没在拖时浮标不存在', () => {
    const wrapper = mountGuides(null)

    expect(wrapper.find('.dt-readout').exists()).toBe(false)
  })
})

/** 框选矩形渲染行为。 */
describe('框选矩形', () => {
  /** 验证框选矩形按传入几何参数渲染并在空值时隐藏。 */
  it('按框的几何摆出来，没在框选时不存在', async () => {
    const wrapper = mountGuides(null)
    expect(wrapper.find('.dt-marquee').exists()).toBe(false)

    await wrapper.setProps({ marquee: { x: 10, y: 20, w: 300, h: 200 } })

    const style = wrapper.get('.dt-marquee').attributes('style')
    expect(style).toContain('left: 10px')
    expect(style).toContain('top: 20px')
    expect(style).toContain('width: 300px')
    expect(style).toContain('height: 200px')
  })
})
