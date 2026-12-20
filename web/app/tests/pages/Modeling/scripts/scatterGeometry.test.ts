/** @fileoverview 散点图五态画幅几何计算契约，覆盖抽样、定轴、参考线、误差带与结论摘要。 */
import { describe, expect, it } from 'vitest'

import type {
  ScatterInput,
  ScatterSeries,
} from '@/pages/Modeling/Canvas/scripts/scatterGeometry'
import { scatterGeometry } from '@/pages/Modeling/Canvas/scripts/scatterGeometry'

const LEFT = 38 // 画幅左边界坐标
const RIGHT = 352 // 画幅右边界坐标
const TOP = 14 // 画幅上边界坐标
const BASELINE = 148 // 画幅底边基线坐标

/**
 * 构造散点几何计算的测试输入。
 * @param patch 需要覆盖的输入字段
 */
function ask(patch: Partial<ScatterInput>): ScatterInput {
  return { mode: 'pairs', series: [], rules: [], band: null, ...patch }
}

/**
 * 将点集包装为单条命名测试序列。
 * @param points 二维坐标点列表
 */
function one(points: readonly (readonly [number, number])[]): ScatterSeries[] {
  return [{ name: '这一路', points }]
}

/** 验证散点画幅在空数据与各类退化数值下的定界与输出行为。 */
describe('散点画幅：定界与退化', () => {
  /** 验证空序列集合返回空白状态与零点摘要。 */
  it('一路点都没有时说清是空的，结论那行不编数', () => {
    const view = scatterGeometry(ask({ series: [] }))

    expect(view.isBlank).toBe(true)
    expect(view.summary).toBe('共 0 个点')
    expect(view.series).toHaveLength(0)
  })

  /** 验证点集为空的序列被过滤且不进入图例。 */
  it('序列在但点是空数组时，这一路整个不进图例也不占色', () => {
    const view = scatterGeometry(
      ask({ series: [{ name: '空的', points: [] }, ...one([[1, 2]])] }),
    )

    expect(view.series).toHaveLength(1)
    expect(view.series[0]?.name).toBe('这一路')
    expect(view.hasLegend).toBe(false)
  })

  /** 验证单点输入正常落在画幅内且不产生 NaN。 */
  it('只有一个点时照样落在画幅里，坐标不出 NaN', () => {
    const view = scatterGeometry(ask({ series: one([[3, 3]]) }))

    expect(view.isBlank).toBe(false)
    expect(view.series[0]?.dotsPath).not.toContain('NaN')
    expect(view.summary).toBe('共 1 个点；两轴同尺 1.5 ~ 4.5，对角线是理想线')
  })

  /** 验证全等坐标输入自动扩展跨度以避免除零。 */
  it('所有点完全一样时把跨度撑开，不会除到 0', () => {
    const view = scatterGeometry(
      ask({
        series: one([
          [5, 5],
          [5, 5],
        ]),
      }),
    )

    expect(view.summary).toContain('两轴同尺 2.5 ~ 7.5')
    expect(view.series[0]?.dotsPath).not.toContain('NaN')
  })

  /** 验证全零点落在画幅正中且具有有效坐标范围。 */
  it('全是 0 时给一个人为的跨度，点落在正中', () => {
    const view = scatterGeometry(ask({ series: one([[0, 0]]) }))

    expect(view.summary).toContain('两轴同尺 -1 ~ 1')
    const middle = `${(LEFT + RIGHT) / 2 - 2.2},${(TOP + BASELINE) / 2}`
    expect(view.series[0]?.dotsPath).toContain(`M${middle}`)
  })

  /** 验证负值与跨零区间完整保留两端范围。 */
  it('负值与跨零一起来时两端都在轴上', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: one([
          [-4, -2],
          [-1, 6],
        ]),
      }),
    )

    expect(view.summary).toBe('共 2 个点；横轴 -4 ~ -1，纵轴 -2 ~ 6')
  })

  /** 验证非有限数值点在计算前被剔除。 */
  it('非有限值直接丢掉，不让整张图变 NaN', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: one([
          [0, 0],
          [Number.NaN, 3],
          [2, Number.POSITIVE_INFINITY],
          [4, 4],
        ]),
      }),
    )

    expect(view.summary).toBe('共 2 个点；横轴 0 ~ 4，纵轴 0 ~ 4')
    expect(view.series[0]?.dotsPath).not.toContain('NaN')
  })
})

/** 验证点数超出上限时的抽样与提示行为。 */
describe('散点画幅：抽样', () => {
  const many: [number, number][] = Array.from({ length: 600 }, (_, at) => [
    at,
    at * 2,
  ])

  /** 验证超上限时执行等距抽样并保留末点与范围。 */
  it('超上限时等距抽样，最后那个点也在——不是只画最早的一段', () => {
    const view = scatterGeometry(ask({ mode: 'series', series: one(many) }))

    expect(view.summary).toContain('共 500 个点')
    expect(view.summary).toContain('横轴 0 ~ 599')
    expect(view.sampledNote).toContain('共 600 个数据点')
  })

  /** 验证未超上限时不输出抽样说明。 */
  it('没超上限时不写抽样那行字', () => {
    const view = scatterGeometry(
      ask({ mode: 'series', series: one(many.slice(0, 500)) }),
    )

    expect(view.sampledNote).toBe('')
    expect(view.summary).toContain('共 500 个点')
  })
})

/** 验证成对、分位、残差与折线四种绘制模式的几何差异。 */
describe('散点画幅：四态', () => {
  const pairs: [number, number][] = [
    [0, 0],
    [10, 8],
  ]

  /** 验证成对模式使用同尺双轴并绘制对角参考线。 */
  it('pairs 两轴同尺，对角线从左下角拉到右上角', () => {
    const view = scatterGeometry(ask({ mode: 'pairs', series: one(pairs) }))

    expect(view.diagonal).toEqual({
      x1: LEFT,
      y1: BASELINE,
      x2: RIGHT,
      y2: TOP,
    })
  })

  /** 验证成对模式等值点正落于对角线且双轴刻度一致。 */
  it('pairs 两轴共用一把尺子，真值等于预测的那个点正落在对角线上', () => {
    const view = scatterGeometry(
      ask({
        mode: 'pairs',
        series: one([
          [0, 0],
          [10, 8],
          [5, 5],
        ]),
      }),
    )

    const middle = `${(LEFT + RIGHT) / 2 - 2.2},${(TOP + BASELINE) / 2}`
    expect(view.series[0]?.dotsPath).toContain(`M${middle}`)
    expect(view.xTicks.map((tick) => tick.text)).toEqual(
      view.yTicks.map((tick) => tick.text),
    )
  })

  /** 验证分位模式使用两轴同尺并输出对角线。 */
  it('qq 也走两轴同尺，对角线是判据本身', () => {
    const view = scatterGeometry(ask({ mode: 'qq', series: one(pairs) }))

    expect(view.diagonal).not.toBeNull()
    expect(view.summary).toContain('两轴同尺')
  })

  /** 验证残差模式绘制零残差线并将零点纳入纵轴范围。 */
  it('residual 不画对角线，改成自带一条零残差线', () => {
    const view = scatterGeometry(
      ask({
        mode: 'residual',
        series: one([
          [1, 2],
          [2, 3],
        ]),
      }),
    )

    expect(view.diagonal).toBeNull()
    expect(view.drawnRules[0]?.text).toBe('零残差 0')
    expect(view.summary).toContain('纵轴 0 ~ 3')
  })

  /** 验证序列模式默认仅绘制折线。 */
  it('series 默认画折线，点默认不画', () => {
    const view = scatterGeometry(ask({ mode: 'series', series: one(pairs) }))

    expect(view.series[0]?.linePoints).not.toBe('')
    expect(view.series[0]?.dotsPath).toBe('')
  })

  /** 验证单点折线回退为点标记路径。 */
  it('只有一个点的折线改画成点——一个点的 polyline 什么都不画', () => {
    const view = scatterGeometry(
      ask({ mode: 'series', series: [{ name: '一格', points: [[1, 1]] }] }),
    )

    expect(view.series[0]?.linePoints).toBe('')
    expect(view.series[0]?.dotsPath).not.toBe('')
  })

  /** 验证同时绘制折线与散点模式均产出对应图形数据。 */
  it('draw=both 时线和点都出', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: [{ name: '两样', points: pairs, draw: 'both' }],
      }),
    )

    expect(view.series[0]?.linePoints).not.toBe('')
    expect(view.series[0]?.dotsPath).not.toBe('')
  })
})

/** 验证多序列色阶、标记形状循环与图例显隐规则。 */
describe('散点画幅：序列色轮与图例', () => {
  const dots: [number, number][] = [
    [0, 0],
    [1, 1],
  ]

  /** 验证前置对比序列不占用常规序列色阶索引。 */
  it('「之前」那一路不占色轮的号，后面那路仍是第一色', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: [
          { name: '原始', points: dots, isBefore: true },
          { name: '聚合后', points: dots },
        ],
      }),
    )

    expect(view.series.map((each) => each.tone)).toEqual(['before', 't0'])
    expect(view.hasLegend).toBe(true)
  })

  /** 验证序列数量超过色阶上限时循环复用颜色与标记形状。 */
  it('序列多过色轮时绕回第一色，标记形状也跟着轮', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: Array.from({ length: 7 }, (_, at) => ({
          name: `第 ${at} 路`,
          points: dots,
        })),
      }),
    )

    expect(view.series.map((each) => each.tone)).toEqual([
      't0',
      't1',
      't2',
      't3',
      't4',
      't5',
      't0',
    ])
    expect(view.series[0]?.shape).toBe('circle')
    expect(view.series[1]?.shape).toBe('square')
    expect(view.series[2]?.shape).toBe('diamond')
  })

  /** 验证不同标记形状生成各自独立的矢量路径。 */
  it('三种标记形状各画各的路径，色档之外还有一重编码', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: Array.from({ length: 3 }, (_, at) => ({
          name: `第 ${at} 路`,
          points: dots,
          draw: 'dots' as const,
        })),
      }),
    )

    expect(view.series[0]?.dotsPath).toContain('a2.2,2.2')
    expect(view.series[1]?.dotsPath).toContain('h4.4v4.4')
    expect(view.series[2]?.dotsPath).toContain('L')
    expect(view.series[2]?.dotsPath).not.toContain('a2.2')
  })

  /** 验证单条普通序列不显示图例。 */
  it('只有一路且不是「之前」时不摆图例', () => {
    const view = scatterGeometry(ask({ mode: 'series', series: one(dots) }))

    expect(view.hasLegend).toBe(false)
  })
})

/** 验证参考线绘制位置、越界文本归类与误差带约束。 */
describe('散点画幅：参考线与 ±σ 带', () => {
  const line: [number, number][] = [
    [0, 0],
    [10, 10],
  ]

  /** 验证越界参考线转为图下文字提示而不绘制出框。 */
  it('落在数据范围之外的参考线不画到框外，改成图下一行字', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: one(line),
        rules: [{ at: 80, label: '八成', intent: 'threshold' }],
      }),
    )

    expect(view.drawnRules).toHaveLength(0)
    expect(view.strayRules[0]?.text).toBe('八成 80')
  })

  /** 验证范围内阈值参考线正常绘制并包含取值标签。 */
  it('界内的阈值线画出来，标签带上取值', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: one(line),
        rules: [{ at: 8, label: '八成', intent: 'threshold' }],
      }),
    )

    expect(view.drawnRules[0]?.intent).toBe('threshold')
    expect(view.drawnRules[0]?.text).toBe('八成 8')
  })

  /** 验证贴近上边界的参考线将标签置于参考线下方。 */
  it('贴着上边框的参考线把标签改摆到线下面', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: one(line),
        rules: [{ at: 10, label: '顶', intent: 'reference' }],
      }),
    )

    const drawn = view.drawnRules[0]
    expect(drawn?.top).toBe(TOP)
    expect(drawn?.labelTop).toBe(TOP + 9)
  })

  /** 验证零高度或上下界倒置的误差带不予绘制。 */
  it('上下界颠倒或压成一条线的带一律不画', () => {
    const flat = scatterGeometry(
      ask({
        mode: 'residual',
        series: one(line),
        band: { low: 2, high: 2, label: '±1σ' },
      }),
    )
    const upside = scatterGeometry(
      ask({
        mode: 'residual',
        series: one(line),
        band: { low: 3, high: 1, label: '±1σ' },
      }),
    )

    expect(flat.band).toBeNull()
    expect(upside.band).toBeNull()
  })

  /** 验证误差带上下界纳入纵轴范围以避免裁剪。 */
  it('±σ 带把自己的上下界一起圈进纵轴，否则会被切掉半截', () => {
    const view = scatterGeometry(
      ask({
        mode: 'residual',
        series: one([
          [1, 1],
          [2, 2],
        ]),
        band: { low: -5, high: 5, label: '±1σ' },
      }),
    )

    expect(view.summary).toContain('纵轴 -5 ~ 5')
    expect(view.band?.height).toBeGreaterThan(0)
    expect(view.band?.label).toBe('±1σ')
  })
})

/** 验证双轴刻度均落在有效画幅边界之内。 */
describe('散点画幅：刻度', () => {
  /** 验证横纵轴刻度坐标均未超出画幅范围。 */
  it('两轴各给一排刻度，坐标落在画幅之内', () => {
    const view = scatterGeometry(
      ask({
        mode: 'series',
        series: one([
          [0, 0],
          [100, 50],
        ]),
      }),
    )

    expect(view.xTicks.length).toBeGreaterThan(0)
    expect(view.yTicks.length).toBeGreaterThan(0)
    for (const tick of view.xTicks) {
      expect(tick.at).toBeGreaterThanOrEqual(LEFT)
      expect(tick.at).toBeLessThanOrEqual(RIGHT)
    }
    for (const tick of view.yTicks) {
      expect(tick.at).toBeGreaterThanOrEqual(TOP)
      expect(tick.at).toBeLessThanOrEqual(BASELINE)
    }
  })
})

/** 验证比率曲线模式的固定量程、画幅尺寸、对角线开关与摘要。 */
describe('散点画幅：比率曲线', () => {
  const curve: [number, number][] = [
    [0, 0],
    [0.2, 0.5],
  ]

  /** 验证比率曲线双轴固定为 0 至 1 量程。 */
  it('两轴钉死在 0–1，不按数据的极值定界', () => {
    const view = scatterGeometry(ask({ mode: 'curve', series: one(curve) }))

    expect(view.xTicks.map((tick) => tick.text)).toEqual([
      '0',
      '0.2',
      '0.4',
      '0.6',
      '0.8',
      '1',
    ])
    expect(view.yTicks.map((tick) => tick.text)).toEqual(
      view.xTicks.map((t) => t.text),
    )
  })

  /** 验证比率曲线采用更高画幅比例。 */
  it('画幅比另外四态高：两轴都是 0–1，横长纵短会把曲线压扁', () => {
    const flat = scatterGeometry(ask({ mode: 'series', series: one(curve) }))
    const tall = scatterGeometry(ask({ mode: 'curve', series: one(curve) }))

    expect(flat.viewBox).toBe('0 0 360 182')
    expect(tall.viewBox).toBe('0 0 360 240')
    expect(tall.plot.baseline).toBe(206)
  })

  /** 验证比率曲线仅在显式开启时绘制对角线。 */
  it('要对角线才画：ROC 与校准要，PR 的基准是另一条横线', () => {
    const bare = scatterGeometry(ask({ mode: 'curve', series: one(curve) }))
    const asked = scatterGeometry(
      ask({ mode: 'curve', series: one(curve), diagonal: true }),
    )

    expect(bare.diagonal).toBeNull()
    expect(asked.diagonal).toEqual({
      x1: LEFT,
      y1: 206,
      x2: RIGHT,
      y2: TOP,
    })
  })

  /** 验证比率曲线摘要说明双轴固定量程。 */
  it('图下那行结论写明两轴的量程', () => {
    const view = scatterGeometry(
      ask({ mode: 'curve', series: one(curve), diagonal: true }),
    )

    expect(view.summary).toBe('共 2 个点；两轴都是 0 ~ 1 的比率，对角线是基准')
  })
})

/** 验证空心点标记的独立路径输出与坏值过滤同步性。 */
describe('散点画幅：空心点', () => {
  const points: [number, number][] = [
    [0.1, 0.2],
    [0.5, 0.6],
    [0.9, 0.9],
  ]

  /** 验证实心与空心点分别输出为独立路径。 */
  it('空心那几个单独一条路径，实心的那几个在另一条', () => {
    const view = scatterGeometry(
      ask({
        mode: 'curve',
        series: [{ name: '校准', points, hollow: [false, true, false] }],
      }),
    )
    const [drawn] = view.series

    expect(drawn?.dotsPath.match(/M/g)).toHaveLength(2)
    expect(drawn?.hollowPath.match(/M/g)).toHaveLength(1)
  })

  /** 验证未配置空心标记时输出空路径。 */
  it('没给空心表时一个空心点都没有', () => {
    const view = scatterGeometry(ask({ mode: 'curve', series: one(points) }))

    expect(view.series[0]?.hollowPath).toBe('')
  })

  /** 验证剔除非有限点后空心标记仍与原始点一一对应。 */
  it('中间那个点是坏值被丢掉后，空心仍跟着原来那个点走', () => {
    const view = scatterGeometry(
      ask({
        mode: 'curve',
        series: [
          {
            name: '校准',
            points: [
              [0.1, 0.2],
              [Number.NaN, 0.5],
              [0.9, 0.9],
            ],
            hollow: [false, false, true],
          },
        ],
      }),
    )
    const [drawn] = view.series
    const hollowLeft = Number(/M([\d.]+),/.exec(drawn?.hollowPath ?? '')?.[1])

    expect(drawn?.dotsPath.match(/M/g)).toHaveLength(1)
    expect(hollowLeft).toBeGreaterThan(LEFT + (RIGHT - LEFT) * 0.85)
  })

  /** 验证仅绘制折线模式时不生成空心点路径。 */
  it('只画线的那一路不画空心点', () => {
    const view = scatterGeometry(
      ask({
        mode: 'curve',
        series: [
          { name: '校准', points, hollow: [true, true, true], draw: 'line' },
        ],
      }),
    )

    expect(view.series[0]?.hollowPath).toBe('')
    expect(view.series[0]?.linePoints).not.toBe('')
  })
})
