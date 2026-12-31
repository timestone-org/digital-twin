/**
 * @fileoverview 验证舞台缩放倍率计算与推荐设计尺寸反函数的往返一致性及各缩放模式契约。
 */
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_MIN_CANVAS_SIZE,
} from '../src/constants'
import { twin2dDesignSize, twin2dFitScales } from '../src/stageFit'
import type { Twin2dBox, Twin2dFitView } from '../src/stageFit'

// 非方形测试容器尺寸
const CELL: Twin2dBox = { width: 1280, height: 480 }

// 当前画布测试尺寸
const CURRENT: Twin2dBox = { width: 900, height: 700 }

// 浮点近似比较的小数位数精度
const ROUNDING = 3

// 全部受支持的缩放模式列表
const MODES = ['contain', 'width', 'height', 'stretch', 'none'] as const

/**
 * 构造指定模式的舞台缩放配置。
 * @param fitMode 缩放模式
 * @param fitPadding 四周留白百分比
 */
function viewOf(
  fitMode: Twin2dFitView['fitMode'],
  fitPadding = TWIN_2D_DEFAULT_FIT_PADDING,
): Twin2dFitView {
  return { fitMode, fitPadding }
}

/** 验证缩放倍率与设计尺寸反函数的往返一致性。 */
describe('倍率与反函数的往返', () => {
  /** 验证各模式下按反函数计算的设计尺寸渲染时倍率近似为 1。 */
  it.each(MODES)('%s 档按反函数配出来的画布，上屏倍率就是 1', (mode) => {
    const view = viewOf(mode)

    const canvas = twin2dDesignSize(CELL, view, CURRENT)

    const [sx, sy] = twin2dFitScales(view, canvas, CELL)
    expect(sx).toBeCloseTo(1, ROUNDING)
    expect(sy).toBeCloseTo(1, ROUNDING)
  })

  /** 验证零留白时 contain 模式的设计尺寸与倍率为精确值。 */
  it('留白为 0 时 contain 的答案就是格子本身，一点不差', () => {
    const view = viewOf('contain', 0)

    expect(twin2dDesignSize(CELL, view, CURRENT)).toEqual(CELL)
    expect(twin2dFitScales(view, CELL, CELL)).toEqual([1, 1])
  })
})

/** 验证各缩放模式下 twin2dDesignSize 的输出契约。 */
describe('反函数', () => {
  /** 验证 contain 模式按留白比例缩减推荐画布尺寸。 */
  it('contain 下是「格子 × (1 − 留白)」，不是格子本身', () => {
    expect(twin2dDesignSize(CELL, viewOf('contain', 4), CURRENT)).toEqual({
      width: 1229,
      height: 461,
    })
  })

  /** 验证 width 模式仅同步宽度并保留当前高度。 */
  it('width 档只钉宽，高原样留给用户', () => {
    expect(twin2dDesignSize(CELL, viewOf('width'), CURRENT)).toEqual({
      width: CELL.width,
      height: CURRENT.height,
    })
  })

  /** 验证 height 模式仅同步高度并保留当前宽度。 */
  it('height 档只钉高，宽原样留给用户', () => {
    expect(twin2dDesignSize(CELL, viewOf('height'), CURRENT)).toEqual({
      width: CURRENT.width,
      height: CELL.height,
    })
  })

  /** 验证 stretch 模式直接对齐容器尺寸且忽略留白。 */
  it('stretch 档两轴都钉成格子，留白一点不吃', () => {
    expect(twin2dDesignSize(CELL, viewOf('stretch', 20), CURRENT)).toEqual(CELL)
  })

  /** 验证容器小于画布最小尺寸时返回夹取后的最小尺寸。 */
  it('格子比画布下限还小时交出夹过的值，不假装配上了', () => {
    const tiny: Twin2dBox = { width: 120, height: 80 }

    const canvas = twin2dDesignSize(tiny, viewOf('stretch'), CURRENT)

    expect(canvas).toEqual({
      width: TWIN_2D_MIN_CANVAS_SIZE,
      height: TWIN_2D_MIN_CANVAS_SIZE,
    })
    expect(twin2dFitScales(viewOf('stretch'), canvas, tiny)[0]).not.toBe(1)
  })
})

/** 验证原尺寸模式恒不缩放的契约。 */
describe('原尺寸那一档', () => {
  /** 验证 none 模式下任何画布尺寸的缩放倍率均恒为 1。 */
  it('倍率恒为 1，格子多大都不缩', () => {
    const view: Twin2dFitView = { fitMode: 'none', fitPadding: 20 }

    for (const canvas of [CELL, CURRENT, { width: 200, height: 2000 }]) {
      expect(twin2dFitScales(view, canvas, CELL)).toEqual([1, 1])
    }
  })

  /** 验证 none 模式下反函数直接返回当前画布尺寸。 */
  it('没有「该配多大」这回事，反函数原样交回当前尺寸', () => {
    const view: Twin2dFitView = { fitMode: 'none', fitPadding: 4 }

    expect(twin2dDesignSize(CELL, view, CURRENT)).toEqual(CURRENT)
  })
})
