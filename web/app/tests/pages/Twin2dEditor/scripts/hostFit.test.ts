/** @fileoverview 2D 画布与宿主大屏格子 1:1 尺寸及缩放口径判定契约测试。 */
import { TWIN_2D_MIN_CANVAS_SIZE, twin2dFitScales } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  twin2dCellOf,
  twin2dHostFitView,
  twin2dParityOf,
  twin2dSeedCanvas,
} from '@/pages/Twin2dEditor/scripts/hostFit'

const CELL = { width: 1280, height: 480 } // 测试用大屏格子尺寸

const DESIGN = { width: 1229, height: 461 } // 默认缩放档对应的 1:1 设计尺寸

/** 验证从宿主节点属性读取缩放档位与留白参数。 */
describe('从大屏节点上读缩放档', () => {
  /** 验证缺省配置返回 contain 模式与默认留白。 */
  it('什么都没配时是 contain + 缺省留白', () => {
    expect(twin2dHostFitView({})).toEqual({ fitMode: 'contain', fitPadding: 4 })
  })

  /** 验证合法配置按原值返回。 */
  it('配了就照配的来', () => {
    expect(twin2dHostFitView({ fitMode: 'stretch', fitPadding: 12 })).toEqual({
      fitMode: 'stretch',
      fitPadding: 12,
    })
  })

  /** 验证非法档位回退 contain 且留白按边界钳位。 */
  it('档位落不到枚举回 contain，留白越界按上下限夹', () => {
    expect(twin2dHostFitView({ fitMode: '拉满一点点' }).fitMode).toBe('contain')
    expect(twin2dHostFitView({ fitPadding: 400 }).fitPadding).toBe(20)
    expect(twin2dHostFitView({ fitPadding: -5 }).fitPadding).toBe(0)
    expect(twin2dHostFitView({ fitPadding: '4' }).fitPadding).toBe(4)
  })
})

/** 验证宿主格子尺寸解析的有效性校验。 */
describe('格子', () => {
  /** 验证正数宽高正常解析为尺寸对象。 */
  it('宽高是正数才算数', () => {
    expect(twin2dCellOf({ w: 640, h: 360 })).toEqual({
      width: 640,
      height: 360,
    })
  })

  /** 验证空节点或非正宽高返回 null。 */
  it('节点没读出来、或宽高不是正数时给 null', () => {
    expect(twin2dCellOf(null)).toBeNull()
    expect(twin2dCellOf({ w: 0, h: 360 })).toBeNull()
    expect(twin2dCellOf({ w: 640, h: -1 })).toBeNull()
  })
})

/** 验证 1:1 匹配判据与缩放比例摘要文本。 */
describe('1:1 的判据', () => {
  /** 验证不匹配时给出推荐设计尺寸与缩放摘要。 */
  it('对不上时给出该配多大，并照实说上屏缩成几成', () => {
    const parity = twin2dParityOf(CELL, twin2dHostFitView({}), {
      width: 1920,
      height: 1080,
    })

    expect(parity.exact).toBe(false)
    expect(parity.design).toEqual(DESIGN)
    expect(parity.summary).toBe('上屏后 43%')
  })

  /** 验证采用推荐设计尺寸后判定为 1:1 且倍率接近 1。 */
  it('按它给的尺寸配完，倍率真的回到 1，判定也跟着改口', () => {
    const view = twin2dHostFitView({})

    const parity = twin2dParityOf(CELL, view, DESIGN)

    expect(parity.exact).toBe(true)
    expect(parity.summary).toBe('1:1 与大屏一致')
    expect(twin2dFitScales(view, DESIGN, CELL)[0]).toBeCloseTo(1, 3)
  })

  /** 验证两轴缩放倍率不一致时分别展示两轴百分比。 */
  it('两轴倍率不同就两个数都写出来', () => {
    const parity = twin2dParityOf(
      CELL,
      { fitMode: 'stretch', fitPadding: 0 },
      { width: 640, height: 480 },
    )

    expect(parity.summary).toBe('上屏后 200% × 100%')
  })

  /** 验证格子小于最小画布下限时不会误判为 1:1。 */
  it('格子比画布下限还小时不认作 1:1', () => {
    const tiny = { width: 120, height: 80 }
    const floor = {
      width: TWIN_2D_MIN_CANVAS_SIZE,
      height: TWIN_2D_MIN_CANVAS_SIZE,
    }

    const parity = twin2dParityOf(
      tiny,
      { fitMode: 'stretch', fitPadding: 0 },
      floor,
    )

    expect(parity.design).toEqual(floor)
    expect(parity.exact).toBe(false)
  })
})

/** 验证新建节点时的默认画布起手尺寸规则。 */
describe('新节点的起手尺寸', () => {
  /** 验证配置键完全缺失时返回 1:1 设计尺寸。 */
  it('这一段整个不存在时给 1:1 的设计尺寸', () => {
    expect(twin2dSeedCanvas({}, 'twin2d', CELL)).toEqual(DESIGN)
  })

  /** 验证配置键已存在时不再覆盖返回 null。 */
  it('已经有配置了就不给，哪怕它是空图', () => {
    expect(twin2dSeedCanvas({ twin2d: {} }, 'twin2d', CELL)).toBeNull()
  })

  /** 验证未知宿主格子尺寸时返回 null。 */
  it('不知道格子多大就不给', () => {
    expect(twin2dSeedCanvas({}, 'twin2d', null)).toBeNull()
  })
})

/** 验证原尺寸模式下超出边界的裁剪提示。 */
describe('超出格子', () => {
  /** 验证原尺寸模式下画布超出格子时追加裁剪提示。 */
  it('原尺寸下画布大过格子时，读数把「会被裁掉」说出来', () => {
    const parity = twin2dParityOf(
      { width: 640, height: 360 },
      { fitMode: 'none', fitPadding: 0 },
      { width: 1280, height: 720 },
    )

    expect(parity.exact).toBe(true)
    expect(parity.summary).toBe('1:1 与大屏一致 · 超出模块边界的部分将被裁剪')
  })

  /** 验证原尺寸模式下画布未超出格子时不追加裁剪提示。 */
  it('画布小于格子时不多这一句', () => {
    const parity = twin2dParityOf(
      { width: 1280, height: 720 },
      { fitMode: 'none', fitPadding: 0 },
      { width: 640, height: 360 },
    )

    expect(parity.summary).toBe('1:1 与大屏一致')
  })

  /** 验证缩放模式 contain 下不追加裁剪提示。 */
  it('完整显示那一档永远不会被裁，也就不多这一句', () => {
    const parity = twin2dParityOf(
      { width: 640, height: 360 },
      { fitMode: 'contain', fitPadding: 4 },
      { width: 4000, height: 4000 },
    )

    expect(parity.summary).not.toContain('裁掉')
  })
})
