/**
 * @fileoverview 验证节点对齐、等距分布、栅格落点与拖动吸附几何行为。
 */
import { describe, expect, it } from 'vitest'

import type { NodeRect } from '@/pages/Modeling/Canvas/scripts/nodeLayout'
import {
  ALIGN_KINDS,
  alignTo,
  distributeAlong,
  snapAgainst,
  snapToGrid,
} from '@/pages/Modeling/Canvas/scripts/nodeLayout'

/**
 * 构造示例节点矩形。
 * @param id 节点标识
 * @param left 左缘横坐标
 * @param top 顶缘纵坐标
 * @param width 矩形宽度
 * @param height 矩形高度
 */
function rect(id: string, left: number, top: number, width = 100, height = 60) {
  return { id, left, top, width, height } satisfies NodeRect
}

/** 节点对齐测试组。 */
describe('对齐', () => {
  const rects = [rect('a', 0, 0, 100, 60), rect('b', 40, 200, 60, 40)]

  /** 验证左对齐将节点左缘对齐到最左位置。 */
  it('左对齐把两张卡片的左缘对到最左那条线上', () => {
    const moves = alignTo(rects, 'left')

    expect(moves.get('a')?.left).toBe(0)
    expect(moves.get('b')?.left).toBe(0)
  })

  /** 验证不同宽度节点右对齐时右缘贴齐。 */
  it('右对齐对的是右缘，宽度不同也要贴齐', () => {
    const moves = alignTo(rects, 'right')

    expect(moves.get('a')?.left).toBe(0)
    expect(moves.get('b')?.left).toBe(40)
  })

  /** 验证水平居中对齐到公共中线。 */
  it('水平居中对的是中线', () => {
    const moves = alignTo(rects, 'center-x')

    expect(moves.get('a')?.left).toBe(0)
    expect(moves.get('b')?.left).toBe(20)
  })

  /** 验证顶对齐和底对齐仅调整纵向坐标。 */
  it('顶对齐与底对齐只动纵向，横向原样不动', () => {
    expect(alignTo(rects, 'top').get('b')).toEqual({ left: 40, top: 0 })
    expect(alignTo(rects, 'bottom').get('a')).toEqual({ left: 0, top: 180 })
  })

  /** 验证垂直居中对齐到横中线。 */
  it('垂直居中对的是横中线', () => {
    expect(alignTo(rects, 'center-y').get('a')?.top).toBe(90)
  })

  /** 验证单节点不产生任何对齐移动。 */
  it('只选中一张时什么都不做——一张卡片没有「对齐」可言', () => {
    for (const kind of ALIGN_KINDS) {
      expect(alignTo([rect('a', 0, 0)], kind).size).toBe(0)
    }
  })
})

/** 节点等距分布测试组。 */
describe('等距分布', () => {
  /** 验证水平等距分布保持两端不动并均分中间间距。 */
  it('两头不动，中间那张按间隙匀开', () => {
    const moves = distributeAlong(
      [rect('a', 0, 0, 100), rect('b', 120, 0, 100), rect('c', 400, 0, 100)],
      'x',
    )

    expect(moves.get('a')?.left).toBe(0)
    expect(moves.get('c')?.left).toBe(400)
    expect(moves.get('b')?.left).toBe(200)
  })

  /** 验证不同宽度节点按间隙而非中心距均分。 */
  it('宽窄不一时匀的是间隙', () => {
    const moves = distributeAlong(
      [rect('a', 0, 0, 100), rect('b', 150, 0, 20), rect('c', 300, 0, 100)],
      'x',
    )

    expect(moves.get('b')?.left).toBe(190)
  })

  /** 验证纵向分布仅调整纵向坐标。 */
  it('纵向分布只动纵向', () => {
    const moves = distributeAlong(
      [
        rect('a', 7, 0, 100, 50),
        rect('b', 7, 60, 100, 50),
        rect('c', 7, 300, 100, 50),
      ],
      'y',
    )

    expect(moves.get('b')).toEqual({ left: 7, top: 150 })
  })

  /** 验证少于三个节点时不执行分布。 */
  it('不足三张时什么都不做——两张之间没有「中间」可匀', () => {
    expect(distributeAlong([rect('a', 0, 0), rect('b', 9, 0)], 'x').size).toBe(
      0,
    )
  })
})

/** 栅格落点吸附测试组。 */
describe('落点', () => {
  /** 验证坐标吸附到指定栅格步长。 */
  it('吸到栅格上', () => {
    expect(snapToGrid({ left: 11, top: 3 }, 8)).toEqual({ left: 8, top: 0 })
  })
})

/** 拖动吸附与参考线测试组。 */
describe('拖动吸附', () => {
  const others = [rect('b', 200, 200, 100, 60)]

  /** 验证靠近左缘时产生位移吸附与竖向参考线。 */
  it('贴近别人的左缘时吸上去，并给一条竖参考线', () => {
    const hit = snapAgainst(rect('a', 197, 0), others, 1)

    expect(hit.delta.left).toBe(3)
    expect(hit.guides).toContainEqual({ axis: 'x', at: 200 })
  })

  /** 验证超出吸附阈值时不吸附也不生成参考线。 */
  it('离得远就不吸，也不画线', () => {
    const hit = snapAgainst(rect('a', 40, 40), others, 1)

    expect(hit.delta).toEqual({ left: 0, top: 0 })
    expect(hit.guides).toEqual([])
  })

  /** 验证节点中线靠近时触发吸附。 */
  it('中线对中线也吸——两张卡片一样宽时这是最常用的一条', () => {
    const hit = snapAgainst(rect('a', 248, 500), others, 1)

    expect(hit.delta.left).toBe(2)
  })

  /** 验证横纵轴可各自独立并同时触发吸附。 */
  it('两个轴各吸各的，横竖可以同时贴上', () => {
    const hit = snapAgainst(rect('a', 197, 203), others, 1)

    expect(hit.delta).toEqual({ left: 3, top: -3 })
    expect(hit.guides).toHaveLength(2)
  })

  /** 验证画布缩小时吸附容差按画布比例放大。 */
  it('缩小时容差按画布像素放大，吸附不会失灵', () => {
    const farAway = rect('a', 180, 0)

    expect(snapAgainst(farAway, others, 1).guides).toEqual([])
    expect(snapAgainst(farAway, others, 0.25).delta.left).toBe(20)
  })

  /** 验证画布放大时吸附容差按画布比例收紧。 */
  it('放大时容差按画布像素收紧，卡片不会离老远就被吸走', () => {
    const nearby = rect('a', 196, 0)

    expect(snapAgainst(nearby, others, 1).delta.left).toBe(4)
    expect(snapAgainst(nearby, others, 2.5).guides).toEqual([])
  })
})
