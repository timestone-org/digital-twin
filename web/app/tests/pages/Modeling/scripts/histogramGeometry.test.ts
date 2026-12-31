/** @fileoverview 验证直方图几何布局在常规及退化输入下的计算与展示口径。 */
import { describe, expect, it } from 'vitest'

import type {
  HistogramBin,
  HistogramInput,
  HistogramMark,
} from '@/pages/Modeling/Canvas/scripts/histogramGeometry'
import { histogramGeometry } from '@/pages/Modeling/Canvas/scripts/histogramGeometry'

/**
 * 使用默认测试参数计算直方图几何视图。
 * @param patch 覆盖默认输入的直方图参数
 */
function viewOf(
  patch: Partial<HistogramInput>,
): ReturnType<typeof histogramGeometry> {
  return histogramGeometry({
    bins: [],
    marks: [],
    offAxis: null,
    curve: null,
    droppedLabel: '丢弃',
    ...patch,
  })
}

// 三箱分布测试夹具
const THREE: HistogramBin[] = [
  { low: -2, high: -1, count: 3 },
  { low: -1, high: 0, count: 9 },
  { low: 0, high: 1, count: 4 },
]

/** 验证直方图柱体的宽度、高度、排序与提示文案计算。 */
describe('柱', () => {
  /** 验证柱宽按数值区间宽度而非等分槽位计算。 */
  it('一箱一根柱，宽度按区间投影而不是等分槽位', () => {
    const view = viewOf({
      bins: [
        { low: 0, high: 1, count: 2 },
        { low: 1, high: 9, count: 2 },
      ],
    })

    expect(view.bars).toHaveLength(2)
    expect(view.bars[1]?.width).toBeGreaterThan(view.bars[0]?.width ?? 0)
  })

  /** 验证最高柱顶齐画幅上沿且其余柱按比例缩放。 */
  it('柱高按最高的一根折算，最高那根顶到画幅上沿', () => {
    const view = viewOf({ bins: THREE })

    expect(view.bars[1]?.keptTop).toBe(view.plot.top)
    expect(view.bars[0]?.keptHeight).toBeLessThan(view.bars[1]?.keptHeight ?? 0)
  })

  /** 验证柱体提示包含区间范围与格式化行数。 */
  it('tooltip 写区间与计数', () => {
    const view = viewOf({ bins: [{ low: -2.5, high: -1, count: 1234 }] })

    expect(view.bars[0]?.title).toBe('-2.5 ~ -1：1,234 行')
  })

  /** 验证存在丢弃计数时提示包含丢弃标签与行数。 */
  it('有丢弃段时 tooltip 连丢了多少一起写', () => {
    const view = viewOf({
      bins: [{ low: 0, high: 1, count: 10, dropped: 3 }],
      droppedLabel: '被裁剪',
    })

    expect(view.bars[0]?.title).toContain('其中 3 行被裁剪')
  })

  /** 验证单箱输入仍正常渲染且不判为空图。 */
  it('只有一根柱时照画，不因为跨度算法退化而消失', () => {
    const view = viewOf({ bins: [{ low: 1, high: 2, count: 5 }] })

    expect(view.bars).toHaveLength(1)
    expect(view.bars[0]?.keptHeight).toBeGreaterThan(0)
    expect(view.isBlank).toBe(false)
  })

  /** 验证零宽区间的柱仍保留最小可渲染宽度。 */
  it('区间宽度为 0 的柱也留得下一根线宽', () => {
    const view = viewOf({ bins: [{ low: 3, high: 3, count: 5 }] })

    expect(view.bars[0]?.width).toBeGreaterThanOrEqual(1)
  })

  /** 验证全零计数时柱高为零且保留坐标轴与汇总文案。 */
  it('全零计数时一根柱都不画，但轴还在', () => {
    const view = viewOf({
      bins: [
        { low: 0, high: 1, count: 0 },
        { low: 1, high: 2, count: 0 },
      ],
    })

    expect(view.bars.every((bar) => bar.keptHeight === 0)).toBe(true)
    expect(view.isBlank).toBe(false)
    expect(view.summary).toBe('轴上共 0 行')
  })

  /** 验证计数极不均衡时较小柱仍保留最小可见高度。 */
  it('计数极不均衡时小柱也留得住', () => {
    const view = viewOf({
      bins: [
        { low: 0, high: 1, count: 1000 },
        { low: 1, high: 2, count: 1 },
      ],
    })

    expect(view.bars[1]?.keptHeight).toBeGreaterThanOrEqual(1)
  })

  /** 验证负值区间柱体按升序从左向右排列。 */
  it('负区间的柱从左往右排', () => {
    const view = viewOf({
      bins: [
        { low: -9, high: -5, count: 1 },
        { low: -5, high: -1, count: 2 },
      ],
    })

    expect(view.bars[0]?.left).toBeLessThan(view.bars[1]?.left ?? 0)
    expect(view.bars[0]?.left).toBe(view.plot.left)
  })
})

/** 验证直方图丢弃段的堆叠几何与边界约束。 */
describe('丢弃段', () => {
  /** 验证丢弃段堆叠于保留段上方且两者高度之和等于总柱高。 */
  it('丢弃段叠在保留段上面，两段合起来是这一箱的全部', () => {
    const view = viewOf({ bins: [{ low: 0, high: 1, count: 10, dropped: 4 }] })
    const bar = view.bars[0]

    expect(bar?.dropTop).toBeLessThan(bar?.keptTop ?? 0)
    expect((bar?.keptHeight ?? 0) + (bar?.dropHeight ?? 0)).toBeCloseTo(
      view.plot.baseline - (bar?.dropTop ?? 0),
    )
  })

  /** 验证负值丢弃计数按零处理。 */
  it('丢弃数是负数时当 0，不画出负高度的柱', () => {
    const view = viewOf({ bins: [{ low: 0, high: 1, count: 10, dropped: -4 }] })

    expect(view.bars[0]?.dropHeight).toBe(0)
    expect(view.hasDropped).toBe(false)
  })

  /** 验证丢弃数超过箱总数时截断至总数且保留段高度为零。 */
  it('丢弃数比总数还大时夹到总数，保留段清零', () => {
    const view = viewOf({ bins: [{ low: 0, high: 1, count: 10, dropped: 99 }] })

    expect(view.bars[0]?.keptHeight).toBe(0)
    expect(view.summary).toContain('丢弃 10 行（100%）')
  })

  /** 验证汇总文案包含总行数、丢弃行数与占比。 */
  it('结论那行写清丢了多少、占几成', () => {
    const view = viewOf({
      bins: [
        { low: 0, high: 1, count: 8, dropped: 2 },
        { low: 1, high: 2, count: 2, dropped: 1 },
      ],
    })

    expect(view.summary).toBe('轴上共 10 行；丢弃 3 行（30%）')
  })
})

/** 验证参考竖线的绘制范围判断与标签对齐方式。 */
describe('参考竖线', () => {
  /** 验证范围内的参考线生成绘制项并携带数值标签。 */
  it('范围之内的画出来，标签带上值', () => {
    const view = viewOf({
      bins: THREE,
      marks: [{ at: 0, label: '零误差', intent: 'warning' }],
    })

    expect(view.drawnMarks).toHaveLength(1)
    expect(view.drawnMarks[0]?.text).toBe('零误差 0')
    expect(view.strayMarks).toHaveLength(0)
  })

  /** 验证超出数据范围的参考线归入离轴提示列表。 */
  it('落在数据范围之外的不画线，改成图下一行字', () => {
    const view = viewOf({
      bins: [{ low: 1, high: 2, count: 5 }],
      marks: [{ at: 12.5, label: '阈值', intent: 'danger' }],
    })

    expect(view.drawnMarks).toHaveLength(0)
    expect(view.strayMarks[0]?.text).toBe('阈值 12.5')
  })

  /** 验证数据区间不含零点时不绘制零误差参考线。 */
  it('全同号的残差让零线落到范围之外', () => {
    const view = viewOf({
      bins: [{ low: 1, high: 2, count: 5 }],
      marks: [{ at: 0, label: '零误差', intent: 'warning' }],
    })

    expect(view.drawnMarks).toHaveLength(0)
  })

  /** 验证右边界参考线标签切换为右对齐。 */
  it('贴着右边的标签改成右对齐，免得写出画幅', () => {
    const view = viewOf({
      bins: THREE,
      marks: [
        { at: -2, label: '下界', intent: 'danger' },
        { at: 1, label: '上界', intent: 'danger' },
      ],
    })

    expect(view.drawnMarks[0]?.anchor).toBe('start')
    expect(view.drawnMarks[1]?.anchor).toBe('end')
  })

  /** 验证标签对齐翻转依据标签自身宽度而非固定边距。 */
  it('长标签离右边还有一截就翻，短标签在同一处不翻', () => {
    /**
     * 构造单条参考线列表。
     * @param label 参考线标签文本
     */
    const marks = (label: string): HistogramMark[] => [
      { at: 0.5, label, intent: 'info' },
    ]
    const long = viewOf({ bins: THREE, marks: marks('上界 P99 分位点') })
    const short = viewOf({ bins: THREE, marks: marks('界') })

    expect(long.drawnMarks[0]?.anchor).toBe('end')
    expect(short.drawnMarks[0]?.anchor).toBe('start')
  })
})

/** 验证多条相邻参考线标签的错行避让与拥挤降级行为。 */
describe('参考线标签的避让', () => {
  const CLIP: HistogramBin[] = Array.from({ length: 12 }, (_, seat) => ({
    low: seat,
    high: seat + 1,
    count: 10,
  }))
  const ONE_LINE: HistogramMark[] = [
    { at: 1.5, label: '下界 P1', intent: 'danger' },
  ]
  const THREE_LINES: HistogramMark[] = [
    ...ONE_LINE,
    { at: 9.4, label: '均值', intent: 'info' },
    { at: 11.2, label: '上界 P99', intent: 'danger' },
  ]

  /** 验证三条相邻参考线的标签在垂直方向错行排列。 */
  it('三条挨得很近的线，标签上下错开而不是叠在一行', () => {
    const view = viewOf({ bins: CLIP, marks: THREE_LINES })
    const tops = view.drawnMarks.map((mark) => mark.labelTop)

    expect(view.drawnMarks.map((mark) => mark.text)).toEqual([
      '下界 P1 1.5',
      '均值 9.4',
      '上界 P99 11.2',
    ])
    expect(new Set(tops).size).toBe(2)
    expect(tops[1]).not.toBe(tops[2])
  })

  /** 验证错行标签对应的参考线顶部同步上移以保持连接。 */
  it('错行的那条线跟着标签一起往上顶，字与线还连着', () => {
    const view = viewOf({ bins: CLIP, marks: THREE_LINES })

    for (const mark of view.drawnMarks) {
      expect(mark.lineTop).toBeLessThan(mark.labelTop)
      expect(mark.lineTop).toBeGreaterThanOrEqual(0)
    }
    expect(view.drawnMarks[1]?.lineTop).toBeLessThan(
      view.drawnMarks[2]?.lineTop ?? 0,
    )
  })

  /** 验证标签错行时增大画幅顶部留白以避免与柱体重叠。 */
  it('错了一行就把画幅顶部让出来，柱子不许压到标签上', () => {
    const one = viewOf({ bins: CLIP, marks: ONE_LINE })
    const three = viewOf({ bins: CLIP, marks: THREE_LINES })

    expect(three.plot.top).toBeGreaterThan(one.plot.top)
    for (const bar of three.bars) {
      expect(bar.keptTop).toBeGreaterThanOrEqual(three.plot.top)
    }
  })

  /** 验证间距充足的参考线保持在同一水平行。 */
  it('离得远的两条线仍旧摆在同一行，不无谓错行', () => {
    const view = viewOf({
      bins: CLIP,
      marks: [
        { at: 1, label: '下界', intent: 'danger' },
        { at: 10, label: '上界', intent: 'danger' },
      ],
    })

    expect(view.drawnMarks[0]?.labelTop).toBe(view.drawnMarks[1]?.labelTop)
    expect(view.plot.top).toBe(viewOf({ bins: CLIP }).plot.top)
  })

  /** 验证两行均无法容纳时隐藏多余标签并在汇总中说明。 */
  it('两行都塞不下的不画字，改由结论那行点名', () => {
    const view = viewOf({
      bins: [{ low: 0, high: 100, count: 10 }],
      marks: [
        { at: 50, label: '下界', intent: 'danger' },
        { at: 51, label: '均值', intent: 'info' },
        { at: 52, label: '上界', intent: 'danger' },
      ],
    })

    expect(view.drawnMarks).toHaveLength(3)
    expect(view.drawnMarks[2]?.text).toBe('')
    expect(view.summary).toContain('上界 52 与相邻的线挤在一处')
  })
})

/** 验证离轴柱的比例尺共享、独立分栏与汇总文案。 */
describe('离轴柱', () => {
  /** 验证离轴柱与主柱共享纵向比例尺并参与最大值缩放。 */
  it('与柱共用同一把纵向尺子，比谁都高时把别的柱压下去', () => {
    const view = viewOf({
      bins: [{ low: 0, high: 1, count: 2 }],
      offAxis: { label: '空值', count: 500 },
    })

    expect(view.offAxis?.top).toBe(view.plot.top)
    expect(view.bars[0]?.keptTop).toBeGreaterThan(view.offAxis?.top ?? 0)
    expect(view.offAxis?.height).toBeLessThanOrEqual(
      view.plot.baseline - view.plot.top,
    )
  })

  /** 验证存在离轴柱时主画幅右边界向内让出独立区域。 */
  it('它独占右边一栏，柱区跟着让出宽度', () => {
    const wide = viewOf({ bins: [{ low: 0, high: 1, count: 2 }] })
    const view = viewOf({
      bins: [{ low: 0, high: 1, count: 2 }],
      offAxis: { label: '空值', count: 3 },
    })

    expect(view.plot.right).toBeLessThan(wide.plot.right)
    expect(view.offAxis?.left).toBeGreaterThan(view.plot.right)
  })

  /** 验证零计数离轴柱不渲染也不占用画幅宽度。 */
  it('计数为 0 的离轴柱不摆，也不占那一栏', () => {
    const bins = [{ low: 0, high: 1, count: 2 }]
    const view = viewOf({ bins, offAxis: { label: '空值', count: 0 } })

    expect(view.offAxis).toBeNull()
    expect(view.plot.right).toBe(viewOf({ bins }).plot.right)
  })

  /** 验证汇总文案注明离轴计数不在主轴统计内。 */
  it('结论那行写明这些行不在这条轴上', () => {
    const view = viewOf({
      bins: [{ low: 0, high: 1, count: 2 }],
      offAxis: { label: '空值', count: 2891 },
    })

    expect(view.summary).toBe('轴上共 2 行；空值：2,891 行（不在这条轴上）')
  })

  /** 验证仅存在离轴柱时仍正常渲染且不判为空图。 */
  it('一根柱都没有但有离轴柱时照画，不当空图', () => {
    const view = viewOf({ offAxis: { label: '空值', count: 12 } })

    expect(view.isBlank).toBe(false)
    expect(view.offAxis?.height).toBeGreaterThan(0)
  })
})

/** 验证正态参考曲线的采样生成与退化省略条件。 */
describe('正态参考曲线', () => {
  /** 验证提供有效均值与离散度时生成参考曲线点集。 */
  it('给了均值与离散度就画一条', () => {
    const view = viewOf({ bins: THREE, curve: { mean: -0.5, sd: 1 } })

    expect(view.curvePoints.split(' ')).toHaveLength(49)
  })

  /** 验证离散度为零时不生成参考曲线。 */
  it('离散度为 0 时不画：那条曲线是一根无穷高的针', () => {
    expect(viewOf({ bins: THREE, curve: { mean: 0, sd: 0 } }).curvePoints).toBe(
      '',
    )
  })

  /** 验证总行数为零时不生成参考曲线。 */
  it('一行数据都没有时不画', () => {
    const view = viewOf({
      bins: [{ low: 0, high: 1, count: 0 }],
      curve: { mean: 0, sd: 1 },
    })

    expect(view.curvePoints).toBe('')
  })

  /** 验证无箱体数据时不生成参考曲线。 */
  it('没有箱子时不画', () => {
    expect(viewOf({ curve: { mean: 0, sd: 1 } }).curvePoints).toBe('')
  })
})

/** 验证坐标轴刻度范围、取整规则与空图判断。 */
describe('刻度与空态', () => {
  /** 验证横轴刻度位置位于柱区水平范围之内。 */
  it('横轴刻度落在柱区之内', () => {
    const view = viewOf({ bins: THREE })

    for (const tick of view.xTicks) {
      expect(tick.at).toBeGreaterThanOrEqual(view.plot.left)
      expect(tick.at).toBeLessThanOrEqual(view.plot.right)
    }
  })

  /** 验证纵轴起始刻度为零且位于基线位置。 */
  it('纵轴刻度是行数，最底下那根是 0', () => {
    const view = viewOf({ bins: THREE })

    expect(view.yTicks[0]?.text).toBe('0')
    expect(view.yTicks[0]?.at).toBe(view.plot.baseline)
  })

  /** 验证纵轴刻度仅输出整数行数。 */
  it('纵轴刻度只给整行数', () => {
    const view = viewOf({ bins: [{ low: 0, high: 1, count: 1 }] })

    expect(view.yTicks.map((tick) => tick.text)).toEqual(['0', '1'])
  })

  /** 验证空箱且无离轴柱时判定为空图。 */
  it('空箱且没有离轴柱时判成空图', () => {
    const view = viewOf({})

    expect(view.isBlank).toBe(true)
    expect(view.bars).toHaveLength(0)
  })
})
