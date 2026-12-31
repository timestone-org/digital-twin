/**
 * @fileoverview 测试 2D 连线圆角折线、正交路由、贝塞尔路径、反向渲染与避障计算。
 */
import { describe, expect, it } from 'vitest'

import type { EdgePathInput } from '../src/edgePath'
import { edgePath, orthogonalRoute, roundCorners } from '../src/edgePath'

// 正向无拐点正交测试基准边配置
const BASE: EdgePathInput = {
  start: { x: 0, y: 0 },
  end: { x: 100, y: 50 },
  startSide: 'right',
  endSide: 'left',
  waypoints: [],
  route: 'orthogonal',
  radius: 8,
  labelAt: 0.5,
  reversed: false,
}

/** 验证 roundCorners 折线圆角转换与退化保护。 */
describe('roundCorners', () => {
  /** 验证点数不足两个时返回空字符串。 */
  it('点不足两个时给空串而不是半截 path', () => {
    expect(roundCorners([], 8)).toBe('')
    expect(roundCorners([{ x: 1, y: 2 }], 8)).toBe('')
  })

  /** 验证两点直接生成直线段。 */
  it('两点直接连一条直线', () => {
    expect(
      roundCorners(
        [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
        8,
      ),
    ).toBe('M0,0 L10,10')
  })

  /** 验证直角拐点生成对应转向的圆弧。 */
  it('直角拐点切出一段圆弧，转向决定 sweep', () => {
    const down = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      8,
    )
    expect(down).toBe('M0,0 L92,0 A8,8 0 0 1 100,8 L100,100')
    const up = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: -100 },
      ],
      8,
    )
    expect(up).toBe('M0,0 L92,0 A8,8 0 0 0 100,-8 L100,-100')
  })

  /** 验证圆角半径受相邻线段长度一半约束。 */
  it('半径被两侧段长各自的一半压住', () => {
    expect(
      roundCorners(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
        8,
      ),
    ).toBe('M0,0 L5,0 A5,5 0 0 1 10,5 L10,10')
  })

  /** 验证过小半径拐点退化为直角。 */
  it('半径不足 0.5 的拐点退回直角', () => {
    expect(
      roundCorners(
        [
          { x: 0, y: 0 },
          { x: 0.6, y: 0 },
          { x: 0.6, y: 10 },
        ],
        8,
      ),
    ).toBe('M0,0 L0.6,0 L0.6,10')
  })

  /** 验证近共线拐点退化为直角。 */
  it('近共线的拐点退回直角，不让弧退化成半圆凸包', () => {
    expect(
      roundCorners(
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 200, y: 1 },
        ],
        8,
      ),
    ).toBe('M0,0 L100,0 L200,1')
  })

  /** 验证超过共线阈值的拐点正常生成圆角。 */
  it('偏转还没到共线阈值时照常上圆角', () => {
    expect(
      roundCorners(
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 200, y: 10 },
        ],
        8,
      ),
    ).toBe('M0,0 L92,0 A8,8 0 0 1 108,0.8 L200,10')
  })

  /** 验证非有限坐标值被收敛为 0。 */
  it('非有限坐标收成 0，不让 NaN 把整条 path 作废', () => {
    expect(
      roundCorners(
        [
          { x: Number.NaN, y: 0 },
          { x: 10, y: 0 },
        ],
        8,
      ),
    ).toBe('M0,0 L10,0')
  })
})

/** 验证 orthogonalRoute 正交走线规则。 */
describe('orthogonalRoute', () => {
  const s = { x: 0, y: 0 }
  const e = { x: 100, y: 50 }

  /** 验证端点近对齐时直接连接。 */
  it('两端几乎对齐时直连，不插多余拐点', () => {
    expect(orthogonalRoute(s, { x: 0.2, y: 100 }, 'top', 'bottom')).toEqual([
      s,
      { x: 0.2, y: 100 },
    ])
    expect(orthogonalRoute(s, { x: 100, y: 0.2 }, 'left', 'right')).toEqual([
      s,
      { x: 100, y: 0.2 },
    ])
  })

  /** 验证双横向出线生成竖中线四点折线。 */
  it('两端都是横向面时走竖中线四点', () => {
    expect(orthogonalRoute(s, e, 'right', 'left')).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
      { x: 100, y: 50 },
    ])
  })

  /** 验证双纵向出线生成横中线四点折线。 */
  it('两端都是纵向面时走横中线四点', () => {
    expect(orthogonalRoute(s, e, 'bottom', 'top')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 25 },
      { x: 100, y: 25 },
      { x: 100, y: 50 },
    ])
  })

  /** 验证一横一纵出线生成单拐点折线。 */
  it('一横一纵时走单拐点 L，横向那端先横走', () => {
    expect(orthogonalRoute(s, e, 'right', 'top')).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
    ])
    expect(orthogonalRoute(s, e, 'top', 'right')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 50 },
      { x: 100, y: 50 },
    ])
  })
})

/** 验证 edgePath 对四种路由模式的计算结果。 */
describe('edgePath 的四档走线', () => {
  /** 验证直线模式端点与中点标签位置。 */
  it('straight 直连两端，标签落在弦上', () => {
    const got = edgePath({ ...BASE, route: 'straight' })
    expect(got.path).toBe('M0,0 L100,50')
    expect(got.points).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 50 },
    ])
    expect(got.label).toEqual({ x: 50, y: 25 })
  })

  /** 验证正交模式生成圆角折线并按弧长定位标签。 */
  it('orthogonal 走圆角折线，标签按弧长落在折线上', () => {
    const got = edgePath(BASE)
    expect(got.path).toBe(
      'M0,0 L42,0 A8,8 0 0 1 50,8 L50,42 A8,8 0 0 0 58,50 L100,50',
    )
    expect(got.points).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
      { x: 100, y: 50 },
    ])
    expect(got.label).toEqual({ x: 50, y: 25 })
  })

  /** 验证 step 模式与 orthogonal 路由结果一致。 */
  it('step 与 orthogonal 是同一条路由', () => {
    expect(edgePath({ ...BASE, route: 'step' })).toEqual(edgePath(BASE))
  })

  /** 验证贝塞尔模式按出线方向生成控制点。 */
  it('bezier 的控制点按两端出线方向外推', () => {
    const got = edgePath({
      ...BASE,
      route: 'bezier',
      end: { x: 100, y: 0 },
    })
    expect(got.path).toBe('M0,0 C40,0 60,0 100,0')
    expect(got.label).toEqual({ x: 50, y: 0 })
  })

  /** 验证贝塞尔控制点外推距离保持最小下限。 */
  it('bezier 的外推量有 40 的下限', () => {
    const got = edgePath({
      ...BASE,
      route: 'bezier',
      end: { x: 10, y: 0 },
    })
    expect(got.path).toBe('M0,0 C40,0 -30,0 10,0')
  })

  /** 验证贝塞尔四个出线方向各自外推控制点。 */
  it('bezier 四档出线方向各推各的', () => {
    /**
     * 计算指定起点出线方向下的贝塞尔路径字符串。
     * @param startSide 起点出线方向
     */
    const at = (startSide: EdgePathInput['startSide']) =>
      edgePath({ ...BASE, route: 'bezier', end: { x: 100, y: 0 }, startSide })
        .path
    expect(at('right')).toContain('C40,0')
    expect(at('left')).toContain('C-40,0')
    expect(at('top')).toContain('C0,-40')
    expect(at('bottom')).toContain('C0,40')
  })

  /** 验证贝塞尔两端箭头各自参照同侧控制点定向。 */
  it('bezier 两端箭头各取各自那一侧的控制点定朝向', () => {
    const got = edgePath({ ...BASE, route: 'bezier', end: { x: 200, y: 100 } })

    expect(got.startFrom.y).toBe(0)
    expect(got.startFrom.x).toBeGreaterThan(0)
    expect(got.endFrom.y).toBe(100)
    expect(got.endFrom.x).toBeLessThan(200)
  })

  /** 验证折线两端箭头参照相邻点位定向。 */
  it('折线两端箭头取紧挨端点的那一个点定朝向', () => {
    const got = edgePath(BASE)

    expect(got.startFrom).toEqual(got.points[1])
    expect(got.endFrom).toEqual(got.points[got.points.length - 2])
  })

  /** 验证贝塞尔路径点列表保留末控制点用于切向对齐。 */
  it('bezier 的 points 多带一个末控制点让箭头与曲线相切', () => {
    const got = edgePath({ ...BASE, route: 'bezier', end: { x: 100, y: 0 } })
    expect(got.points).toEqual([
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 100, y: 0 },
    ])
  })
})

/** 验证手动拐点、圆角半径与标签弧长比例行为。 */
describe('edgePath 的拐点与半径', () => {
  /** 验证非空拐点列表优先于自动走线策略。 */
  it('拐点非空时优先于走线档位', () => {
    const got = edgePath({
      ...BASE,
      route: 'straight',
      waypoints: [{ x: 50, y: 0 }],
    })
    expect(got.points).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 50 },
    ])
    expect(got.path).not.toBe('M0,0 L100,50')
  })

  /** 验证半径为 0 时生成尖角折线。 */
  it('半径 0 时每个拐点都是直角', () => {
    const got = edgePath({
      ...BASE,
      waypoints: [{ x: 50, y: 0 }],
      radius: 0,
    })
    expect(got.path).toBe('M0,0 L50,0 L100,50')
  })

  /** 验证 labelAt 按折线弧长比例定位标签。 */
  it('labelAt 是沿折线弧长的比例，不是端点的线性插值', () => {
    const got = edgePath({ ...BASE, route: 'straight', labelAt: 0.25 })
    expect(got.label).toEqual({ x: 25, y: 12.5 })
    const bent = edgePath({ ...BASE, labelAt: 0.25 })
    expect(bent.label).toEqual({ x: 37.5, y: 0 })
  })
})

/** 验证反向渲染对端点、出线方向、拐点与标签位置的对称处理。 */
describe('edgePath 的反向渲染', () => {
  const waypoints = [
    { x: 30, y: 0 },
    { x: 30, y: 50 },
  ]

  /** 验证反向渲染互换起止端点。 */
  it('端点互换', () => {
    const got = edgePath({ ...BASE, route: 'straight', reversed: true })
    expect(got.path).toBe('M100,50 L0,0')
    expect(got.points).toEqual([
      { x: 100, y: 50 },
      { x: 0, y: 0 },
    ])
  })

  /** 验证反向渲染同步互换起止出线方向。 */
  it('side 跟着互换，折线形状才对称', () => {
    const forward = edgePath({ ...BASE, endSide: 'top' })
    const reversed = edgePath({ ...BASE, endSide: 'top', reversed: true })
    expect(reversed.points).toEqual([...forward.points].reverse())
  })

  /** 验证反向渲染反转拐点顺序。 */
  it('拐点整体反序，路径不会自己交叉', () => {
    const forward = edgePath({ ...BASE, waypoints })
    const reversed = edgePath({ ...BASE, waypoints, reversed: true })
    expect(reversed.points).toEqual([...forward.points].reverse())
    expect(reversed.points).not.toEqual([BASE.end, ...waypoints, BASE.start])
  })

  /** 验证反向渲染不修改输入拐点数组。 */
  it('不就地反转调用方的拐点数组', () => {
    const mine = [
      { x: 30, y: 0 },
      { x: 30, y: 50 },
    ]
    edgePath({ ...BASE, waypoints: mine, reversed: true })
    expect(mine).toEqual([
      { x: 30, y: 0 },
      { x: 30, y: 50 },
    ])
  })

  /** 验证反向渲染的标签位置与正向对称位置重合。 */
  it('标签比例跟着反向量，与正向的 1-t 处重合', () => {
    const reversed = edgePath({
      ...BASE,
      route: 'straight',
      labelAt: 0.25,
      reversed: true,
    })
    const forward = edgePath({ ...BASE, route: 'straight', labelAt: 0.75 })
    expect(reversed.label.x).toBeCloseTo(forward.label.x, 6)
    expect(reversed.label.y).toBeCloseTo(forward.label.y, 6)
  })
})

/** 验证避开端点包围盒的自动正交走线行为。 */
describe('绕开端点的自动正交线', () => {
  const facing: EdgePathInput = {
    ...BASE,
    start: { x: 100, y: 30 },
    end: { x: 103, y: 40 },
    endpointBoxes: [
      { x: 50, y: 30, w: 100, h: 60 },
      { x: 153, y: 30, w: 100, h: 60 },
    ],
  }

  /** 验证狭窄间隙下仍能生成符合端点方向的正交路径。 */
  it('狭缝内依然能转弯并沿两端的方向接回', () => {
    const result = edgePath(facing)
    expect(result.points.slice(1, -1)).toHaveLength(2)
    for (const corner of result.points.slice(1, -1)) {
      expect(corner.x).toBeGreaterThan(100)
      expect(corner.x).toBeLessThan(103)
    }
    expect(result.startFrom.y).toBe(30)
    expect(result.endFrom.y).toBe(40)
  })

  /** 验证避障正交线的反向渲染沿同一路径逆行。 */
  it('反向渲染沿同一条避障折线逆行', () => {
    const geometry = {
      ...facing,
      endSide: 'right' as const,
      end: { x: 203, y: 40 },
    }
    const forward = edgePath(geometry)
    const reverse = edgePath({ ...geometry, reversed: true })
    expect(reverse.points).toEqual([...forward.points].reverse())
    expect(reverse.startFrom).toEqual(forward.endFrom)
    expect(reverse.endFrom).toEqual(forward.startFrom)
  })

  /** 验证手动折点不受自动避障逻辑修改。 */
  it('手动折点的位置和圆角不受避障影响', () => {
    const waypoints = [
      { x: 140, y: 45 },
      { x: 80, y: 50 },
    ]
    const manual = edgePath({ ...facing, waypoints })
    expect(manual.points).toEqual([facing.start, ...waypoints, facing.end])
    expect(manual.path).toBe(roundCorners(manual.points, facing.radius))
  })

  /** 验证端点包围盒重叠时仍输出有效正交路径。 */
  it('设备重叠且堵住引线时保留可绘制的正交线及出线方向', () => {
    const overlap: EdgePathInput = {
      ...facing,
      end: { x: 90, y: 40 },
      endpointBoxes: [
        { x: 50, y: 30, w: 100, h: 60 },
        { x: 140, y: 30, w: 100, h: 60 },
      ],
    }
    const result = edgePath(overlap)
    expect(result.startFrom.x).toBeGreaterThan(overlap.start.x)
    expect(result.endFrom.x).toBeLessThan(overlap.end.x)
    expect(result.path).not.toMatch(/NaN| A/)
  })
})
