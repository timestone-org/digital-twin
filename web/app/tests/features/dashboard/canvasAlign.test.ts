/** @fileoverview 校验画布矩形夹边、相交判定、对齐、分布、找空位与整理行为。 */
import { describe, expect, it } from 'vitest'

import {
  alignRects,
  clampRect,
  distributeRects,
  findFreeSlot,
  rectsOverlap,
  tidyRects,
} from '@/features/dashboard/canvasAlign'

const DESIGN = { width: 1000, height: 800 } // 测试画布设计尺寸

/** 矩形夹边与相交判定测试。 */
describe('夹边界', () => {
  /** 验证越界矩形被夹回画布范围内且宽高不低于下限。 */
  it('越界矩形夹回，宽高不小于下限', () => {
    expect(
      clampRect({ x: -50, y: 790, w: 2000, h: 0 }, DESIGN, 24, 24),
    ).toEqual({ x: 0, y: 776, w: 1000, h: 24 })
  })

  /** 验证两个重叠矩形被判定为相交。 */
  it('相交判定', () => {
    expect(
      rectsOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 9, y: 9, w: 10, h: 10 }),
    ).toBe(true)
  })
})

/** 矩形对齐测试。 */
describe('对齐', () => {
  const rects = [
    { x: 10, y: 10, w: 100, h: 50 },
    { x: 200, y: 100, w: 50, h: 100 },
  ]

  /** 验证左对齐与底对齐分别以包围盒左缘和底缘为基准。 */
  it('左对齐取包围盒左缘，底对齐取包围盒底缘', () => {
    expect(alignRects(rects, 'left').map((rect) => rect.x)).toEqual([10, 10])
    expect(alignRects(rects, 'bottom').map((rect) => rect.y)).toEqual([
      150, 100,
    ])
  })

  /** 验证水平居中以包围盒中线为基准。 */
  it('水平居中以包围盒中线为基准', () => {
    const centered = alignRects(rects, 'hcenter')
    expect(centered.map((rect) => rect.x + rect.w / 2)).toEqual([130, 130])
  })

  /** 验证单矩形对齐返回等值新副本。 */
  it('单个矩形原样返回，且不是同一引用', () => {
    const single = [{ x: 1, y: 2, w: 3, h: 4 }]
    const out = alignRects(single, 'left')
    expect(out).toEqual(single)
    expect(out[0]).not.toBe(single[0])
  })
})

/** 矩形等距分布测试。 */
describe('分布', () => {
  /** 验证分布保持首尾位置不动并使中间矩形等间距。 */
  it('首尾不动，中间等间距', () => {
    const rects = [
      { x: 0, y: 0, w: 100, h: 10 },
      { x: 130, y: 0, w: 100, h: 10 },
      { x: 400, y: 0, w: 100, h: 10 },
    ]
    const out = distributeRects(rects, 'x')
    expect(out[0]?.x).toBe(0)
    expect(out[2]?.x).toBe(400)
    expect(out[1]?.x).toBe(200)
  })

  /** 验证不足三个矩形时保持原位置返回。 */
  it('不足三个原样返回', () => {
    const rects = [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 50, y: 0, w: 10, h: 10 },
    ]
    expect(distributeRects(rects, 'x')).toEqual(rects)
  })

  /** 验证分布结果保持与输入相同的顺序。 */
  it('入参顺序与返回顺序一致，与轴向位置无关', () => {
    const rects = [
      { x: 400, y: 0, w: 100, h: 10 },
      { x: 0, y: 0, w: 100, h: 10 },
      { x: 130, y: 0, w: 100, h: 10 },
    ]
    const out = distributeRects(rects, 'x')
    expect(out[0]?.x).toBe(400)
    expect(out[1]?.x).toBe(0)
    expect(out[2]?.x).toBe(200)
  })
})

/** 找空位与自动整理测试。 */
describe('找空位与整理', () => {
  /** 验证找空位避开已有矩形并返回首个可用坐标。 */
  it('避开已有矩形找到第一个不重叠的位置', () => {
    const slot = findFreeSlot({
      rects: [{ id: 'a', x: 0, y: 0, w: 500, h: 100 }],
      w: 400,
      h: 100,
      design: DESIGN,
      stepX: 100,
      stepY: 100,
    })
    expect(slot).toEqual({ x: 500, y: 0, inBounds: true })
  })

  /** 验证画布已满时显式返回越界标记。 */
  it('满布时报 inBounds: false 而不是静默塞出画布', () => {
    const slot = findFreeSlot({
      rects: [{ id: 'a', x: 0, y: 0, w: 1000, h: 800 }],
      w: 1000,
      h: 800,
      design: DESIGN,
      stepX: 100,
      stepY: 100,
    })
    expect(slot.inBounds).toBe(false)
  })

  /** 验证整理消除矩形重叠并保持宽高与原有顺序。 */
  it('整理消除重叠、保持宽高与入参顺序', () => {
    const rects = [
      { id: 'a', x: 0, y: 0, w: 300, h: 100 },
      { id: 'b', x: 50, y: 20, w: 300, h: 100 },
    ]
    const out = tidyRects(rects, DESIGN, 100, 100)
    expect(out.map((rect) => rect.id)).toEqual(['a', 'b'])
    const first = out[0]
    const second = out[1]
    expect(first !== undefined && second !== undefined).toBe(true)
    if (first !== undefined && second !== undefined) {
      expect(rectsOverlap(first, second)).toBe(false)
      expect(first.w).toBe(300)
      expect(second.w).toBe(300)
    }
  })
})
