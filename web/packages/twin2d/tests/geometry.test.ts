/**
 * @fileoverview 测试 2D 节点几何包围盒、周长参数化、方向法线与折线弧长插值函数。
 */
import { describe, expect, it } from 'vitest'

import type { Box } from '../src/geometry'
import {
  anchorPoint,
  perimTToSide,
  perimeterPoint,
  pointAlong,
  polylineLength,
  projectToPerimT,
  resolveSide,
  sideNormal,
  wrap01,
} from '../src/geometry'

const BOX: Box = { x: 50, y: 30, w: 100, h: 60 } // 中心在 (50, 30) 的测试矩形

/** 验证 wrap01 将数值折入 [0, 1) 区间。 */
describe('wrap01', () => {
  /** 验证非有限数值归零。 */
  it('非有限值一律收成 0', () => {
    expect(wrap01(Number.NaN)).toBe(0)
    expect(wrap01(Number.POSITIVE_INFINITY)).toBe(0)
    expect(wrap01(Number.NEGATIVE_INFINITY)).toBe(0)
  })

  /** 验证整圈值与负值正确折回标准区间。 */
  it('整圈与负数都折进 [0,1)', () => {
    expect(wrap01(1)).toBe(0)
    expect(wrap01(1.25)).toBeCloseTo(0.25, 10)
    expect(wrap01(-0.25)).toBeCloseTo(0.75, 10)
    expect(wrap01(0.5)).toBe(0.5)
  })
})

/** 验证 anchorPoint 计算各边锚点坐标。 */
describe('anchorPoint', () => {
  /** 验证省略参数时默认取各边中点。 */
  it('不给 t 时落在边中点', () => {
    expect(anchorPoint(BOX, 'top')).toEqual({ x: 50, y: 0 })
    expect(anchorPoint(BOX, 'right')).toEqual({ x: 100, y: 30 })
    expect(anchorPoint(BOX, 'bottom')).toEqual({ x: 50, y: 60 })
    expect(anchorPoint(BOX, 'left')).toEqual({ x: 0, y: 30 })
  })

  /** 验证锚点沿对应边线性移动。 */
  it('t 沿边线性推进', () => {
    expect(anchorPoint(BOX, 'top', 0.25)).toEqual({ x: 25, y: 0 })
    expect(anchorPoint(BOX, 'left', 1)).toEqual({ x: 0, y: 60 })
  })

  /** 验证越界比例被钳制在边端点处。 */
  it('越界的 t 夹到两端而不是外推', () => {
    expect(anchorPoint(BOX, 'top', -3)).toEqual({ x: 0, y: 0 })
    expect(anchorPoint(BOX, 'right', 9)).toEqual({ x: 100, y: 60 })
  })

  /** 验证非有限比例回退到边起点。 */
  it('非有限的 t 收成起点而不是产出 NaN 坐标', () => {
    expect(anchorPoint(BOX, 'bottom', Number.NaN)).toEqual({ x: 0, y: 60 })
  })
})

/** 验证 sideNormal 返回各边朝外单位法向量。 */
describe('sideNormal', () => {
  /** 验证四条边的法向量朝向正确。 */
  it('四档边各朝盒外，y 轴向下所以 top 是 -1', () => {
    expect(sideNormal('top')).toEqual({ x: 0, y: -1 })
    expect(sideNormal('right')).toEqual({ x: 1, y: 0 })
    expect(sideNormal('bottom')).toEqual({ x: 0, y: 1 })
    expect(sideNormal('left')).toEqual({ x: -1, y: 0 })
  })

  /** 验证每次调用返回独立法向量对象。 */
  it('每次给一份新的，改了返回值不会污染下一次', () => {
    const one = sideNormal('top')
    one.x = 99
    expect(sideNormal('top')).toEqual({ x: 0, y: -1 })
  })
})

/** 验证 perimeterPoint 在四个角点处的坐标与法线。 */
describe('perimeterPoint 的四个角点', () => {
  /** 验证 t=0 位于左上角及对应法线。 */
  it('t=0 是左上角，法线 (-√½,-√½)', () => {
    const hit = perimeterPoint(BOX, 0)
    expect(hit.point).toEqual({ x: 0, y: 0 })
    expect(hit.normal).toEqual({ x: -Math.SQRT1_2, y: -Math.SQRT1_2 })
  })

  /** 验证 t=0.25 位于右上角及对应法线。 */
  it('t=.25 是右上角，法线 (√½,-√½)', () => {
    const hit = perimeterPoint(BOX, 0.25)
    expect(hit.point).toEqual({ x: 100, y: 0 })
    expect(hit.normal).toEqual({ x: Math.SQRT1_2, y: -Math.SQRT1_2 })
  })

  /** 验证 t=0.5 位于右下角及对应法线。 */
  it('t=.5 是右下角，法线 (√½,√½)', () => {
    const hit = perimeterPoint(BOX, 0.5)
    expect(hit.point).toEqual({ x: 100, y: 60 })
    expect(hit.normal).toEqual({ x: Math.SQRT1_2, y: Math.SQRT1_2 })
  })

  /** 验证 t=0.75 位于左下角及对应法线。 */
  it('t=.75 是左下角，法线 (-√½,√½)', () => {
    const hit = perimeterPoint(BOX, 0.75)
    expect(hit.point).toEqual({ x: 0, y: 60 })
    expect(hit.normal).toEqual({ x: -Math.SQRT1_2, y: Math.SQRT1_2 })
  })
})

/** 验证 perimeterPoint 在四条边上的参数方向与法线。 */
describe('perimeterPoint 的四段', () => {
  /** 验证顶边自左向右参数化且法线朝上。 */
  it('top 段自左向右，法线朝上', () => {
    expect(perimeterPoint(BOX, 0.025).point.x).toBeCloseTo(10, 6)
    expect(perimeterPoint(BOX, 0.125).point.x).toBeCloseTo(50, 6)
    expect(perimeterPoint(BOX, 0.225).point.x).toBeCloseTo(90, 6)
    expect(perimeterPoint(BOX, 0.125).point.y).toBe(0)
    expect(perimeterPoint(BOX, 0.125).normal).toEqual({ x: 0, y: -1 })
  })

  /** 验证右边自上而下参数化且法线朝右。 */
  it('right 段自上而下，法线朝右', () => {
    expect(perimeterPoint(BOX, 0.275).point.y).toBeCloseTo(6, 6)
    expect(perimeterPoint(BOX, 0.375).point.y).toBeCloseTo(30, 6)
    expect(perimeterPoint(BOX, 0.475).point.y).toBeCloseTo(54, 6)
    expect(perimeterPoint(BOX, 0.375).point.x).toBe(100)
    expect(perimeterPoint(BOX, 0.375).normal).toEqual({ x: 1, y: 0 })
  })

  /** 验证底边自右向左参数化且法线朝下。 */
  it('bottom 段是反向参数化的：t 变大 x 反而变小', () => {
    expect(perimeterPoint(BOX, 0.525).point.x).toBeCloseTo(90, 6)
    expect(perimeterPoint(BOX, 0.625).point.x).toBeCloseTo(50, 6)
    expect(perimeterPoint(BOX, 0.725).point.x).toBeCloseTo(10, 6)
    expect(perimeterPoint(BOX, 0.625).point.y).toBe(60)
    expect(perimeterPoint(BOX, 0.625).normal).toEqual({ x: 0, y: 1 })
  })

  /** 验证左边自下而上参数化且法线朝左。 */
  it('left 段是反向参数化的：t 变大 y 反而变小', () => {
    expect(perimeterPoint(BOX, 0.775).point.y).toBeCloseTo(54, 6)
    expect(perimeterPoint(BOX, 0.875).point.y).toBeCloseTo(30, 6)
    expect(perimeterPoint(BOX, 0.975).point.y).toBeCloseTo(6, 6)
    expect(perimeterPoint(BOX, 0.875).point.x).toBe(0)
    expect(perimeterPoint(BOX, 0.875).normal).toEqual({ x: -1, y: 0 })
  })

  /** 验证四段按顺时针方向连续绕行。 */
  it('四段按 top→right→bottom→left 顺时针绕行', () => {
    /**
     * 计算指定周长参数处取整后的坐标点。
     * @param t 周长参数
     */
    const corner = (t: number) => {
      const point = perimeterPoint(BOX, t).point
      return { x: Math.round(point.x), y: Math.round(point.y) }
    }
    expect([0.025, 0.275, 0.525, 0.775].map(corner)).toEqual([
      { x: 10, y: 0 },
      { x: 100, y: 6 },
      { x: 90, y: 60 },
      { x: 0, y: 54 },
    ])
  })

  /** 验证超出整圈的参数值折回等价位置。 */
  it('超出一圈的 t 折回同一处', () => {
    expect(perimeterPoint(BOX, 1.1)).toEqual(perimeterPoint(BOX, 0.1))
    expect(perimeterPoint(BOX, -0.9).point.x).toBeCloseTo(40, 6)
  })
})

/** 验证 projectToPerimT 坐标到周长参数的反投影。 */
describe('projectToPerimT', () => {
  /** 验证盒外坐标投影至最近边对应位置。 */
  it('盒外的点投到最近的那条边', () => {
    expect(projectToPerimT(BOX, { x: 60, y: -20 })).toBeCloseTo(0.15, 10)
    expect(projectToPerimT(BOX, { x: 140, y: 45 })).toBeCloseTo(0.4375, 10)
    expect(projectToPerimT(BOX, { x: -10, y: 15 })).toBeCloseTo(0.9375, 10)
  })

  /** 验证四边段内点正反投影可还原参数值。 */
  it('是周长参数化的逆：四段各三点往返回同一个 t', () => {
    const perSegment = [0.05, 0.125, 0.2]
    for (const seg of [0, 0.25, 0.5, 0.75]) {
      for (const offset of perSegment) {
        const t = seg + offset
        const back = projectToPerimT(BOX, perimeterPoint(BOX, t).point)
        expect(back).toBeCloseTo(t, 10)
      }
    }
  })

  /** 验证等距中心点按默认顺序优先投影至顶边。 */
  it('盒心到四边并列时按 top 优先落在上边', () => {
    expect(projectToPerimT(BOX, { x: 50, y: 30 })).toBeCloseTo(0.125, 10)
  })

  /** 验证零尺寸包围盒不会触发除零异常。 */
  it('零宽零高的盒不产生除零', () => {
    const t = projectToPerimT({ x: 0, y: 0, w: 0, h: 0 }, { x: 0, y: 0 })
    expect(Number.isNaN(t)).toBe(false)
    expect(t).toBe(0)
  })

  /** 验证非有限坐标回退为 0。 */
  it('非有限坐标收成 0 而不是把 NaN 传下去', () => {
    expect(projectToPerimT(BOX, { x: Number.NaN, y: 10 })).toBe(0)
  })
})

/** 验证 perimTToSide 周长参数到边名的映射。 */
describe('perimTToSide', () => {
  /** 验证顺时针各区间与边界点归属对应边。 */
  it('四段按顺时针分档，边界归后一段', () => {
    expect(perimTToSide(0.1)).toBe('top')
    expect(perimTToSide(0.25)).toBe('right')
    expect(perimTToSide(0.3)).toBe('right')
    expect(perimTToSide(0.5)).toBe('bottom')
    expect(perimTToSide(0.75)).toBe('left')
    expect(perimTToSide(0.9)).toBe('left')
  })

  /** 验证越界参数先折回标准区间再判定边名。 */
  it('超出一圈的 t 先折回再分档', () => {
    expect(perimTToSide(1.1)).toBe('top')
  })
})

/** 验证 resolveSide 对显式与自动出线方向的解析。 */
describe("resolveSide 把 side:'auto' 解析成四档", () => {
  const SQUARE: Box = { x: 0, y: 0, w: 80, h: 80 }

  /** 验证显式方向直接原样返回。 */
  it('已经是四档之一就原样返回，不看落点', () => {
    expect(resolveSide(BOX, 'left', { kind: 'perim', t: 0.1 })).toBe('left')
    expect(resolveSide(BOX, 'bottom', { kind: 'xy', x: 0, y: 0 })).toBe(
      'bottom',
    )
  })

  /** 验证周长端口按参数区间推导边方向。 */
  it('perim 端口按 t 落在哪条边推', () => {
    expect(resolveSide(BOX, 'auto', { kind: 'perim', t: 0.1 })).toBe('top')
    expect(resolveSide(BOX, 'auto', { kind: 'perim', t: 0.3 })).toBe('right')
    expect(resolveSide(BOX, 'auto', { kind: 'perim', t: 0.6 })).toBe('bottom')
    expect(resolveSide(BOX, 'auto', { kind: 'perim', t: 0.9 })).toBe('left')
  })

  /** 验证相对坐标端口按最近边推导方向。 */
  it('xy 端口按到四边的最近边推', () => {
    expect(resolveSide(BOX, 'auto', { kind: 'xy', x: 0.5, y: 0.1 })).toBe('top')
    expect(resolveSide(BOX, 'auto', { kind: 'xy', x: 0.9, y: 0.5 })).toBe(
      'right',
    )
    expect(resolveSide(BOX, 'auto', { kind: 'xy', x: 0.5, y: 0.9 })).toBe(
      'bottom',
    )
    expect(resolveSide(BOX, 'auto', { kind: 'xy', x: 0.1, y: 0.5 })).toBe(
      'left',
    )
  })

  /** 验证最近边判断依据实际像素距离。 */
  it('xy 的距离按像素算，不按归一值', () => {
    const flat: Box = { x: 0, y: 0, w: 200, h: 50 }
    expect(resolveSide(flat, 'auto', { kind: 'xy', x: 0.1, y: 0.3 })).toBe(
      'top',
    )
  })

  /** 验证中心等距位置优先解析为顶边。 */
  it('xy 端口在正中心四边等距时按 top 优先', () => {
    expect(resolveSide(SQUARE, 'auto', { kind: 'xy', x: 0.5, y: 0.5 })).toBe(
      'top',
    )
  })

  /** 验证左上角等距位置优先解析为顶边。 */
  it('xy 端口在左上角并列时同样按 top 优先', () => {
    expect(resolveSide(SQUARE, 'auto', { kind: 'xy', x: 0.2, y: 0.2 })).toBe(
      'top',
    )
  })

  /** 验证越界及非有限相对坐标的钳制与回退。 */
  it('xy 越界先夹进 0..1，非有限收成中心', () => {
    expect(resolveSide(BOX, 'auto', { kind: 'xy', x: 5, y: 0.5 })).toBe('right')
    expect(resolveSide(BOX, 'auto', { kind: 'xy', x: -5, y: 0.5 })).toBe('left')
    expect(
      resolveSide(SQUARE, 'auto', { kind: 'xy', x: Number.NaN, y: 0.5 }),
    ).toBe('top')
  })
})

/** 验证 polylineLength 折线总长度计算。 */
describe('polylineLength', () => {
  /** 验证空表与单点折线长度为 0。 */
  it('点不足两个时没有长度', () => {
    expect(polylineLength([])).toBe(0)
    expect(polylineLength([{ x: 3, y: 4 }])).toBe(0)
  })

  /** 验证多段折线累计长度计算准确。 */
  it('逐段累加', () => {
    expect(
      polylineLength([
        { x: 0, y: 0 },
        { x: 3, y: 4 },
      ]),
    ).toBe(5)
    expect(
      polylineLength([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ]),
    ).toBe(20)
  })
})

/** 验证 pointAlong 按折线弧长比例取点。 */
describe('pointAlong', () => {
  const line = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]
  const bend = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ]

  /** 验证空表返回原点而单点表返回该点。 */
  it('空表回原点、单点表回那个点', () => {
    expect(pointAlong([], 0.5)).toEqual({ x: 0, y: 0 })
    expect(pointAlong([{ x: 7, y: 8 }], 0.5)).toEqual({ x: 7, y: 8 })
  })

  /** 验证单段折线内按比例线性插值。 */
  it('按弧长比例在段内线性插值', () => {
    expect(pointAlong(line, 0)).toEqual({ x: 0, y: 0 })
    expect(pointAlong(line, 0.5)).toEqual({ x: 5, y: 0 })
    expect(pointAlong(line, 1)).toEqual({ x: 10, y: 0 })
  })

  /** 验证跨段弧长比例落入对应后续线段。 */
  it('跨段时按累计弧长落到后一段上', () => {
    expect(pointAlong(bend, 0.25)).toEqual({ x: 5, y: 0 })
    expect(pointAlong(bend, 0.75)).toEqual({ x: 10, y: 5 })
  })

  /** 验证越界比例被钳制至起止端点。 */
  it('比例越界夹到两端', () => {
    expect(pointAlong(bend, -1)).toEqual({ x: 0, y: 0 })
    expect(pointAlong(bend, 2)).toEqual({ x: 10, y: 10 })
  })

  /** 验证非有限比例回退到起点。 */
  it('非有限比例收成起点', () => {
    expect(pointAlong(bend, Number.NaN)).toEqual({ x: 0, y: 0 })
  })

  /** 验证零长度折线不触发除零错误。 */
  it('零长折线不做除零', () => {
    const same = [
      { x: 5, y: 5 },
      { x: 5, y: 5 },
    ]
    expect(pointAlong(same, 0.5)).toEqual({ x: 5, y: 5 })
  })
})
