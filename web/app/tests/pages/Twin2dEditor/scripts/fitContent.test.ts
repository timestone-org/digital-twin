/** @fileoverview 2D 画布裁切至内容范围及等量留白计算契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_FIT_MARGIN,
  twin2dContentBox,
  twin2dContentFitOf,
  twin2dFitToContent,
} from '@/pages/Twin2dEditor/scripts/fitContent'

const STYLE = { id: 's1', name: '方块', size: { w: 40, h: 20 } } // 测试用节点样式

// 内容偏居右下角且两轴大于最小画布下限的基准配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 1600, height: 900, grid: 20 },
  styles: [STYLE],
  nodes: [
    { id: 'a', styleId: 's1', x: 300, y: 200 },
    { id: 'b', styleId: 's1', x: 500, y: 400 },
  ],
})

// 含靠左上角标注的测试配置
const WITH_MARK: Twin2dConfig = normalizeTwin2dConfig({
  ...CONFIG,
  marks: [{ id: 'm1', kind: 'rect', x: 100, y: 120, w: 60, h: 40 }],
})

/** 验证画布内容外接盒计算规则。 */
describe('外接盒', () => {
  /** 验证多个节点的外接盒取并集。 */
  it('两个节点各按自己的盒算，取并集', () => {
    expect(twin2dContentBox(CONFIG)).toEqual({
      x: 300,
      y: 200,
      w: 240,
      h: 220,
    })
  })

  /** 验证标注边界也纳入外接盒计算。 */
  it('标注也算进去', () => {
    expect(twin2dContentBox(WITH_MARK)).toEqual({
      x: 100,
      y: 120,
      w: 440,
      h: 300,
    })
  })

  /** 验证空画布的外接盒与裁切方案均为 null。 */
  it('一件都没画时给 null', () => {
    const empty = normalizeTwin2dConfig({ canvas: { width: 800, height: 600 } })

    expect(twin2dContentBox(empty)).toBeNull()
    expect(twin2dContentFitOf(empty)).toBeNull()
  })
})

/** 验证画布裁切与平移行为。 */
describe('裁一次', () => {
  /** 验证裁切后画布尺寸等于内容尺寸加双倍留白。 */
  it('画布收成内容加两圈留白', () => {
    const fit = twin2dContentFitOf(CONFIG)

    expect(fit?.canvas).toEqual({
      width: 240 + TWIN_2D_FIT_MARGIN * 2,
      height: 220 + TWIN_2D_FIT_MARGIN * 2,
    })
  })

  /** 验证节点坐标整体平移至留白起点。 */
  it('全图挪到留白那一角，节点坐标跟着变', () => {
    const fit = twin2dContentFitOf(CONFIG)
    const next = twin2dFitToContent(CONFIG, fit ?? never())

    expect(next.nodes.map((node) => ({ x: node.x, y: node.y }))).toEqual([
      { x: TWIN_2D_FIT_MARGIN, y: TWIN_2D_FIT_MARGIN },
      { x: TWIN_2D_FIT_MARGIN + 200, y: TWIN_2D_FIT_MARGIN + 200 },
    ])
  })

  /** 验证标注坐标随节点同步平移。 */
  it('标注跟着一起挪', () => {
    const fit = twin2dContentFitOf(WITH_MARK)
    const next = twin2dFitToContent(WITH_MARK, fit ?? never())

    expect(next.marks[0]?.x).toBe(TWIN_2D_FIT_MARGIN)
    expect(next.marks[0]?.y).toBe(TWIN_2D_FIT_MARGIN)
  })

  /** 验证重复裁切已贴合内容的配置返回原引用。 */
  it('裁完再量一次就已经贴着内容了，第二下什么都不改', () => {
    const first = twin2dContentFitOf(CONFIG)
    const next = twin2dFitToContent(CONFIG, first ?? never())

    const again = twin2dContentFitOf(next)

    expect(again?.exact).toBe(true)
    expect(twin2dFitToContent(next, again ?? never())).toBe(next)
  })

  /** 验证内容过小时画布尺寸受最小下限保护。 */
  it('内容比画布下限还小时按下限给，不产一个画不出来的画布', () => {
    const tiny = normalizeTwin2dConfig({
      canvas: { width: 1600, height: 900, grid: 20 },
      styles: [STYLE],
      nodes: [{ id: 'a', styleId: 's1', x: 300, y: 200 }],
    })

    expect(twin2dContentFitOf(tiny)?.canvas).toEqual({
      width: 200,
      height: 200,
    })
  })
})

/** 量不出来就让用例当场红，而不是拿一个兜底值糊过去。 */
function never(): never {
  throw new Error('这张图应该量得出外接盒')
}
