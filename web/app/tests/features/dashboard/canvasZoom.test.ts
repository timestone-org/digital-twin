/** @fileoverview 校验画布缩放钳位、逐档缩放、滚轮缩放、百分比标签与锚点滚动计算。 */
import { describe, expect, it } from 'vitest'

import {
  MAX_ZOOM,
  MIN_ZOOM,
  anchorScroll,
  clampZoom,
  stepZoom,
  wheelZoom,
  zoomPercent,
} from '@/features/dashboard/canvasZoom'

/** 缩放钳位测试。 */
describe('钳位', () => {
  /** 验证非法倍率回退默认值，越界倍率钳制在允许范围内。 */
  it('非法值回 1，越界夹到上下限', () => {
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampZoom(0)).toBe(1)
    expect(clampZoom(-2)).toBe(1)
    expect(clampZoom(0.01)).toBe(MIN_ZOOM)
    expect(clampZoom(99)).toBe(MAX_ZOOM)
  })
})

/** 逐档缩放测试。 */
describe('逐档', () => {
  /** 验证升降操作分别切换到相邻档位。 */
  it('升降各取相邻档位', () => {
    expect(stepZoom(1, 1)).toBe(1.5)
    expect(stepZoom(1, -1)).toBe(0.75)
  })

  /** 验证接近档位边界的浮点误差不会跳错档位。 */
  it('浮点尾巴不会把当前档算成下一档', () => {
    expect(stepZoom(0.7499999, 1)).toBe(1)
    expect(stepZoom(0.7500001, -1)).toBe(0.5)
  })

  /** 验证极值档位继续升降时保持在上下限内。 */
  it('两端钳到上下限', () => {
    expect(stepZoom(3, 1)).toBe(MAX_ZOOM)
    expect(stepZoom(0.25, -1)).toBe(MIN_ZOOM)
  })
})

/** 滚轮缩放测试。 */
describe('滚轮', () => {
  /** 验证等量反向滚轮输入后恢复原始倍率。 */
  it('同样格数放大再缩小回到原倍率', () => {
    const zoomedIn = wheelZoom(1, -100)
    expect(wheelZoom(zoomedIn, 100)).toBeCloseTo(1, 10)
  })

  /** 验证滚轮增量为零或非法时保持原倍率不变。 */
  it('deltaY 为 0 或非法时不动', () => {
    expect(wheelZoom(1.5, 0)).toBe(1.5)
    expect(wheelZoom(1.5, Number.NaN)).toBe(1.5)
  })
})

/** 缩放标签与锚点滚动测试。 */
describe('标签与锚点', () => {
  /** 验证倍率转换为取整百分比文本且非法值回退默认值。 */
  it('百分比取整', () => {
    expect(zoomPercent(0.460999)).toBe('46%')
    expect(zoomPercent(Number.NaN)).toBe('100%')
  })

  /** 验证锚点滚动保持设计坐标在屏幕上的位置且不产生负值。 */
  it('锚点滚动让设计坐标落回原屏幕位置，且不出负', () => {
    expect(anchorScroll(50, 100, 200, 2, 300)).toBe(250)
    expect(anchorScroll(0, 0, 0, 1, 500)).toBe(0)
  })
})
