/**
 * @fileoverview 验证网格吸附、缩放阈值换算及同级节点边线参考线吸附契约。
 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_DEFAULT_SNAP,
  TWIN_2D_SNAP_THRESHOLD,
  snapNodeBox,
  snapPoint,
  snapThresholdOf,
  snapValue,
} from '@/pages/Twin2dEditor/scripts/snapping'
import type { Twin2dSnapOptions } from '@/pages/Twin2dEditor/scripts/snapping'

const ON: Twin2dSnapOptions = { ...TWIN_2D_DEFAULT_SNAP } // 启用完整吸附的配置
const OFF: Twin2dSnapOptions = { ...ON, enabled: false } // 关闭吸附的配置
const NO_GUIDES: Twin2dSnapOptions = { ...ON, guides: false } // 仅禁用参考线的配置

const BOX = { x: 23, y: 37, w: 100, h: 50 } // 测试用节点包围盒

/** 验证单值与坐标点的网格吸附规则。 */
describe('吸网格', () => {
  /** 验证正负数值均吸附到最近栅格刻度。 */
  it('吸到最近的一格', () => {
    expect(snapValue(23, 20)).toBe(20)
    expect(snapValue(31, 20)).toBe(40)
    expect(snapValue(-31, 20)).toBe(-40)
  })

  /** 验证非正步长时返回原数值。 */
  it('步长非正时原样返回', () => {
    expect(snapValue(23, 0)).toBe(23)
  })

  /** 验证非数值坐标按 0 处理。 */
  it('坐标不是数时按 0 算', () => {
    expect(snapValue(NaN, 20)).toBe(0)
  })

  /** 验证坐标点两轴同步对齐网格。 */
  it('落点两轴一起吸', () => {
    expect(snapPoint({ x: 23, y: 37 }, ON)).toEqual({ x: 20, y: 40 })
  })

  /** 验证关闭吸附时坐标点保持原值。 */
  it('关掉吸附之后落点一动不动', () => {
    expect(snapPoint({ x: 23, y: 37 }, OFF)).toEqual({ x: 23, y: 37 })
  })
})

/** 验证缩放倍率对吸附阈值的换算。 */
describe('阈值换算', () => {
  /** 验证阈值随缩放倍率成反比变化。 */
  it('倍率越大，设计像素里的吸附圈越小', () => {
    expect(snapThresholdOf(2)).toBe(TWIN_2D_SNAP_THRESHOLD / 2)
    expect(snapThresholdOf(0.5)).toBe(TWIN_2D_SNAP_THRESHOLD * 2)
  })

  /** 验证非法倍率回退至基础阈值。 */
  it('倍率非正或不是数时按原值算', () => {
    expect(snapThresholdOf(0)).toBe(TWIN_2D_SNAP_THRESHOLD)
    expect(snapThresholdOf(NaN)).toBe(TWIN_2D_SNAP_THRESHOLD)
  })
})

/** 验证节点包围盒的边线与网格联合吸附。 */
describe('节点吸附', () => {
  /** 验证无同级节点时回退为网格吸附且不返回参考线。 */
  it('没有同级可吸时只吸网格', () => {
    expect(snapNodeBox(BOX, [], ON)).toEqual({ x: 20, y: 40, guides: [] })
  })

  /** 验证阈值内的同级边线吸附优先于网格并返回参考线。 */
  it('阈值之内的同级边线压过网格，并交出一条参考线', () => {
    const peers = [{ x: 18, y: 200, w: 100, h: 50 }]

    expect(snapNodeBox(BOX, peers, ON)).toEqual({
      x: 18,
      y: 40,
      guides: [{ axis: 'x', at: 18 }],
    })
  })

  /** 验证支持同级节点中心线对齐并输出中线参考线。 */
  it('中线对中线也算一次对齐', () => {
    const box = { x: 3, y: 37, w: 100, h: 50 }
    const peers = [{ x: 30, y: 400, w: 46, h: 50 }]

    expect(snapNodeBox(box, peers, ON)).toEqual({
      x: 3,
      y: 40,
      guides: [{ axis: 'x', at: 53 }],
    })
  })

  /** 验证横纵两轴独立匹配同级边线。 */
  it('两轴各自吸各自的边线', () => {
    const peers = [{ x: 18, y: 34, w: 100, h: 50 }]

    expect(snapNodeBox(BOX, peers, ON).guides).toEqual([
      { axis: 'x', at: 18 },
      { axis: 'y', at: 34 },
    ])
  })

  /** 验证超出阈值的同级边线不触发参考线吸附。 */
  it('阈值之外的同级不吸，落回网格', () => {
    const peers = [{ x: 10, y: 200, w: 100, h: 50 }]

    expect(snapNodeBox(BOX, peers, ON)).toEqual({ x: 20, y: 40, guides: [] })
  })

  /** 验证关闭参考线时仍保留网格吸附。 */
  it('只关参考线时仍吸网格，但不再交出参考线', () => {
    const peers = [{ x: 18, y: 200, w: 100, h: 50 }]

    expect(snapNodeBox(BOX, peers, NO_GUIDES)).toEqual({
      x: 20,
      y: 40,
      guides: [],
    })
  })

  /** 验证关闭吸附后跳过网格与边线吸附。 */
  it('关掉吸附之后网格与边线都不吸', () => {
    const peers = [{ x: 18, y: 34, w: 100, h: 50 }]

    expect(snapNodeBox(BOX, peers, OFF)).toEqual({ x: 23, y: 37, guides: [] })
  })

  /** 验证多个候选同级边线中选取距离最近者。 */
  it('两条同级都够得着时吸更近的那一条', () => {
    const peers = [
      { x: 18, y: 200, w: 100, h: 50 },
      { x: 21, y: 200, w: 100, h: 50 },
    ]

    expect(snapNodeBox(BOX, peers, ON).x).toBe(21)
  })
})
