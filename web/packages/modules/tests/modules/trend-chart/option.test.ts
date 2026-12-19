/**
 * @fileoverview 趋势图配置与 ECharts 服务端渲染的契约测试。
 * 数据和图例约定见 docs/MODULE_TREND_CHART_DESIGN.md。
 */
import { LineChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  buildTrendOption,
  markLineCarrier,
  pickedSeriesValue,
  stackWarningOf,
  tickFormatter,
} from '../../../src/modules/trend-chart/option'
import {
  SPAN_DAY_MS,
  SPAN_YEAR_MS,
} from '../../../src/modules/trend-chart/options'
import {
  buildSeriesViews,
  historyFieldKey,
  SERIES_ITEMS_KEY,
  type SeriesView,
} from '../../../src/modules/trend-chart/series'
import { bottomBand } from '../../../src/shared/chart/chartKit'
import type { ChartTheme } from '../../../src/shared/chart/theme'

const THEME: ChartTheme = {
  palette: ['tone-a', 'tone-b', 'tone-c'],
  text: 'tone-text',
  textMuted: 'tone-muted',
  axisLine: 'tone-axis',
  splitLine: 'tone-split',
  accent: 'tone-accent',
  idle: 'tone-idle',
  tooltipBg: 'tone-bg',
  tooltipBorder: 'tone-border',
}

const VARS: Record<string, string> = { '--brand': '#336699' }

function resolve(name: string): string {
  return VARS[name] ?? ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function call(raw: unknown, params: unknown): string {
  return typeof raw === 'function'
    ? String((raw as (input: unknown) => unknown)(params))
    : ''
}

const TWO = [
  { name: '进水', unit: '℃' },
  { name: '回水', unit: '℃' },
]

/** 一条序列的原始点，时刻按分钟递增。 */
function points(
  start: number,
  ...values: number[]
): { t: number; v: number }[] {
  return values.map((v, index) => ({ t: start + index * 60_000, v }))
}

function viewsOf(
  config: Record<string, unknown>,
  rows: readonly unknown[],
  states: readonly ('ok' | 'pending' | 'error')[] = [],
): SeriesView[] {
  const slots: Record<string, { state: 'ok' | 'pending' | 'error' }> = {}
  rows.forEach((_, index) => {
    slots[historyFieldKey(index)] = { state: states[index] ?? 'ok' }
  })
  return buildSeriesViews({ config, rows, slots })
}

function optionOf(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
): Record<string, unknown> {
  return asRecord(buildTrendOption(config, views, THEME, resolve))
}

function seriesAt(
  option: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  return asRecord(asArray(option.series)[index])
}

const BASE = { [SERIES_ITEMS_KEY]: TWO }
const ROWS = [
  { series: 3, seriesPoints: points(1_700_000_000_000, 1, 2, 3) },
  { series: 6, seriesPoints: points(1_700_000_000_000, 4, 5, 6) },
]

describe('绘图区', () => {
  it('字体设置应用到轴、图例、提示和数据标签', () => {
    const config = {
      ...BASE,
      axisLabelFontSize: 15,
      axisNameFontSize: 16,
      legendFontSize: 14,
      tooltipFontSize: 18,
      labelFontSize: 13,
      showValueLabel: true,
    }
    const option = optionOf(config, viewsOf(config, ROWS))
    for (const axis of [option.xAxis, ...asArray(option.yAxis)]) {
      expect(asRecord(asRecord(axis).axisLabel).fontSize).toBe(15)
      expect(asRecord(asRecord(axis).nameTextStyle).fontSize).toBe(16)
    }
    expect(asRecord(asRecord(option.legend).textStyle).fontSize).toBe(14)
    expect(asRecord(asRecord(option.tooltip).textStyle).fontSize).toBe(18)
    expect(asRecord(seriesAt(option, 0).label).fontSize).toBe(13)
  })

  it('窄幅时间轴收起重叠标签并采用配置的分段密度', () => {
    const axis = asRecord(optionOf({ ...BASE, timeSplits: 4 }, []).xAxis)
    expect(axis.splitNumber).toBe(4)
    expect(asRecord(axis.axisLabel).hideOverlap).toBe(true)
  })

  it('时间网格默认关闭，开启时使用主题分隔线', () => {
    const defaults = optionOf(BASE, [])
    const enabled = optionOf({ ...BASE, showTimeGrid: true }, [])

    expect(asRecord(defaults.xAxis).splitLine).toEqual({ show: false })
    expect(asRecord(enabled.xAxis).splitLine).toEqual({
      show: true,
      lineStyle: { color: THEME.splitLine },
    })
    expect(asRecord(asArray(enabled.yAxis)[0]).splitLine).toEqual(
      asRecord(asArray(defaults.yAxis)[0]).splitLine,
    )
  })

  it('刻度文字用 echarts 6 的那一对键收进绘图区，不写作废了的 containLabel', () => {
    const grid = asRecord(optionOf(BASE, []).grid)

    expect('containLabel' in grid).toBe(false)
    expect(grid.outerBoundsMode).toBe('same')
    expect(grid.outerBoundsContain).toBe('all')
  })
})

describe('时间轴', () => {
  it('是时间轴而不是类目轴，两条窗口不同的系列才对得齐', () => {
    const option = optionOf(BASE, viewsOf(BASE, ROWS))

    expect(asRecord(option.xAxis).type).toBe('time')
    expect(seriesAt(option, 0).data).toEqual([
      [1_700_000_000_000, 1],
      [1_700_000_060_000, 2],
      [1_700_000_120_000, 3],
    ])
  })

  it('刻度按实际跨度分四档写法', () => {
    const at = Date.UTC(2026, 1, 3, 4, 5, 6)
    const local = new Date(at)
    const hh = String(local.getHours()).padStart(2, '0')

    expect(tickFormatter(60_000)(at)).toBe(
      `${hh}:${String(local.getMinutes()).padStart(2, '0')}:06`,
    )
    expect(tickFormatter(SPAN_DAY_MS - 1)(at)).toBe(
      `${hh}:${String(local.getMinutes()).padStart(2, '0')}`,
    )
    expect(tickFormatter(SPAN_DAY_MS + 1)(at)).toContain('-')
    expect(tickFormatter(SPAN_YEAR_MS + 1)(at)).toBe(
      `${String(local.getFullYear())}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`,
    )
  })

  it('两端留白收的是一对百分比串，收布尔会被静默忽略', () => {
    expect(asRecord(optionOf(BASE, []).xAxis).boundaryGap).toEqual([0, 0])
    expect(
      asRecord(optionOf({ ...BASE, boundaryGap: true }, []).xAxis).boundaryGap,
    ).toEqual(['2%', '2%'])
  })

  it('轴名留空时整个键都不写，不摆一个空名字', () => {
    const named = optionOf({ ...BASE, xAxisName: ' 时间 ' }, [])

    expect(asRecord(named.xAxis).name).toBe('时间')
    expect('name' in asRecord(optionOf(BASE, []).xAxis)).toBe(false)
  })
})

describe('逐条状态落在图例上', () => {
  it('没数的那几条照常进 option、data 给空数组', () => {
    const views = viewsOf(BASE, ROWS, ['ok', 'error'])
    const option = optionOf({ ...BASE, showLegend: true }, views)

    expect(asArray(option.series).map((item) => asRecord(item).name)).toEqual([
      '进水',
      '回水（读取失败）',
    ])
    expect(seriesAt(option, 1).data).toEqual([])
  })

  it('图例上每一个名字都与某条 series 的 name 逐字相同', () => {
    const views = viewsOf(BASE, ROWS, ['ok', 'pending'])
    const option = optionOf({ ...BASE, showLegend: true }, views)
    const names = asArray(option.series).map((item) => asRecord(item).name)

    expect(
      asArray(asRecord(option.legend).data).map((item) => asRecord(item).name),
    ).toEqual(names)
  })

  it('取不到的那一条图例文字置灰，图例本身缺省开着', () => {
    const views = viewsOf(BASE, ROWS, ['ok', 'error'])
    const legend = asRecord(optionOf(BASE, views).legend)
    const items = asArray(legend.data).map((item) => asRecord(item))

    expect(asRecord(items[0]?.textStyle).color).toBe('tone-text')
    expect(asRecord(items[1]?.textStyle).color).toBe('tone-muted')
    expect(asRecord(items[1]?.itemStyle).color).toBe('tone-muted')
  })

  it('关掉图例就只剩一个 show:false，不留半份数据', () => {
    expect(optionOf({ ...BASE, showLegend: false }, []).legend).toEqual({
      show: false,
    })
  })
})

describe('画法与配色', () => {
  it('五档画法各自只改折线本身的形状', () => {
    const views = viewsOf(BASE, ROWS)

    expect(
      seriesAt(optionOf({ ...BASE, chartStyle: 'smooth' }, views), 0).smooth,
    ).toBe(true)
    expect(
      seriesAt(optionOf({ ...BASE, chartStyle: 'step' }, views), 0).step,
    ).toBe('end')
    expect(
      seriesAt(optionOf({ ...BASE, chartStyle: 'stackedArea' }, views), 0)
        .stack,
    ).toBe('trend')
    expect('stack' in seriesAt(optionOf(BASE, views), 0)).toBe(false)
  })

  it('时间戳不完全对齐时保留原曲线并停用堆叠', () => {
    const start = 1_700_000_000_000
    const config = { ...BASE, chartStyle: 'stackedArea' }
    const views = viewsOf(config, [
      { series: 2, seriesPoints: points(start, 1, 2) },
      { series: 4, seriesPoints: points(start + 60_000, 3, 4) },
    ])
    const option = optionOf(config, views)

    expect(seriesAt(option, 0).data).toEqual([
      [start, 1],
      [start + 60_000, 2],
    ])
    expect(seriesAt(option, 1).data).toEqual([
      [start + 60_000, 3],
      [start + 120_000, 4],
    ])
    expect('stack' in seriesAt(option, 0)).toBe(false)
    expect(seriesAt(option, 0).name).toBe('进水')
    expect(stackWarningOf(config, views)).toBe(
      '时间轴未对齐，当前按独立面积曲线显示',
    )
  })

  it('完全交错的多系列不扩成时间戳笛卡尔积', () => {
    const start = 1_700_000_000_000
    const config = { ...BASE, chartStyle: 'stackedArea' }
    const views = viewsOf(config, [
      { series: 2, seriesPoints: points(start, 1, 2) },
      { series: 4, seriesPoints: points(start + 30_000, 3, 4) },
    ])
    const option = optionOf(config, views)

    expect(asArray(seriesAt(option, 0).data)).toHaveLength(2)
    expect(asArray(seriesAt(option, 1).data)).toHaveLength(2)
    expect('stack' in seriesAt(option, 1)).toBe(false)
  })

  it('窗内无点的系列不应让其余对齐曲线退出堆叠', () => {
    const start = 1_700_000_000_000
    const config = {
      ...BASE,
      chartStyle: 'stackedArea',
      [SERIES_ITEMS_KEY]: [...TWO, { name: '空窗' }],
    }
    const views = viewsOf(config, [
      { series: 2, seriesPoints: points(start, 1, 2) },
      { series: 4, seriesPoints: points(start, 3, 4) },
      { series: null, seriesPoints: [] },
    ])
    const option = optionOf(config, views)

    expect(seriesAt(option, 0).stack).toBe('trend')
    expect(seriesAt(option, 1).stack).toBe('trend')
    expect(stackWarningOf(config, views)).toBe('')
  })

  it('面积曲线可选平滑，切回折线或阶梯时保留对应几何', () => {
    const views = viewsOf(BASE, ROWS)
    const smooth = (chartStyle: string, areaSmooth?: boolean) =>
      seriesAt(optionOf({ ...BASE, chartStyle, areaSmooth }, views), 0).smooth

    expect(smooth('area')).toBe(false)
    expect(smooth('area', true)).toBe(true)
    expect(smooth('stackedArea', true)).toBe(true)
    expect(smooth('line', true)).toBe(false)
    expect(smooth('step', true)).toBe(false)
  })

  it('面积填充只在带面积的两档上出现，其余档整个键都不写', () => {
    const views = viewsOf(BASE, ROWS)

    expect('areaStyle' in seriesAt(optionOf(BASE, views), 0)).toBe(false)
    expect(
      asRecord(
        seriesAt(optionOf({ ...BASE, chartStyle: 'area' }, views), 0).areaStyle,
      ).opacity,
    ).toBe(0.18)
  })

  it('渐变末端色填了就用它，留空由主色派生同色渐隐', () => {
    const views = viewsOf(
      { ...BASE, [SERIES_ITEMS_KEY]: [{ color: 'var(--brand)' }] },
      [ROWS[0]],
    )
    const shared = {
      ...BASE,
      [SERIES_ITEMS_KEY]: [{ color: 'var(--brand)' }],
      chartStyle: 'area',
      areaGradient: true,
    }
    const derived = asRecord(
      asRecord(seriesAt(optionOf(shared, views), 0).areaStyle).color,
    )
    const explicit = asRecord(
      asRecord(
        seriesAt(
          optionOf({ ...shared, areaGradientTo: 'var(--brand)' }, views),
          0,
        ).areaStyle,
      ).color,
    )

    expect(derived.type).toBe('linear')
    expect(asRecord(asArray(derived.colorStops)[1]).color).toBe(
      'rgba(51, 102, 153, 0)',
    )
    expect(asRecord(asArray(explicit.colorStops)[1]).color).toBe('#336699')
  })

  it('取不到颜色时省掉那个键，绝不写 color 空串', () => {
    const bare: ChartTheme = { ...THEME, palette: [] }
    const views = viewsOf(BASE, ROWS)
    const option = asRecord(
      buildTrendOption(
        { ...BASE, chartStyle: 'area', areaGradient: true },
        views,
        bare,
        resolve,
      ),
    )
    const series = asRecord(asArray(option.series)[0])

    expect('color' in asRecord(series.lineStyle)).toBe(false)
    expect('color' in asRecord(series.areaStyle)).toBe(false)
  })

  it('逐条固定色压过色板，色板按文档序取而不是按第几条画得出来', () => {
    const config = {
      [SERIES_ITEMS_KEY]: [
        { name: '甲' },
        { name: '乙', color: 'var(--brand)' },
      ],
    }
    const views = viewsOf(config, ROWS, ['error', 'ok'])
    const option = optionOf(config, views)

    expect(asRecord(seriesAt(option, 0).lineStyle).color).toBe('tone-a')
    expect(asRecord(seriesAt(option, 1).lineStyle).color).toBe('#336699')
  })
})

describe('双轴与参考线', () => {
  const config = {
    [SERIES_ITEMS_KEY]: [
      { name: '功率', axis: 'right' },
      { name: '温度', axis: 'left' },
    ],
    refLines: [{ value: 80, label: '上限' }],
  }

  it('副轴由系列所属轴自动推导，不受遗留 dualAxis 值影响', () => {
    const legacyFalse = { ...config, dualAxis: false }
    const withRight = optionOf(legacyFalse, viewsOf(legacyFalse, ROWS))
    const allLeft = {
      ...config,
      dualAxis: true,
      [SERIES_ITEMS_KEY]: [{ name: '功率' }, { name: '温度' }],
    }

    expect(asArray(withRight.yAxis)).toHaveLength(2)
    expect(seriesAt(withRight, 0).yAxisIndex).toBe(1)
    expect(
      asArray(optionOf(allLeft, viewsOf(allLeft, ROWS)).yAxis),
    ).toHaveLength(1)
  })

  it('存在右轴系列时逐条挂对轴，右轴不再画一遍分隔线', () => {
    const option = optionOf(config, viewsOf(config, ROWS))

    expect(asArray(option.yAxis)).toHaveLength(2)
    expect(seriesAt(option, 0).yAxisIndex).toBe(1)
    expect(seriesAt(option, 1).yAxisIndex).toBe(0)
    expect(asRecord(asArray(option.yAxis)[1]).splitLine).toEqual({
      show: false,
    })
  })

  // ⚠ echarts 只按系列数据算轴范围，参考线在数据范围外就落到绘图区外面去了
  it('参考线的值并进挂线那根轴的范围，数据够不着阈值时线也看得见', () => {
    const option = optionOf(config, viewsOf(config, ROWS))
    const axes = asArray(option.yAxis).map(asRecord)

    expect(axes[0]?.dataMax).toBe(80)
    expect(axes[0]?.dataMin).toBe(80)
    expect(axes[1]?.dataMax).toBeUndefined()
  })

  it('没配参考线时不写数据范围', () => {
    const option = optionOf(BASE, viewsOf(BASE, ROWS))

    expect(asRecord(asArray(option.yAxis)[0]).dataMax).toBeUndefined()
  })

  it('参考线只挂一条 series，且挂在左轴那一条上', () => {
    const option = optionOf(config, viewsOf(config, ROWS))

    expect('markLine' in seriesAt(option, 0)).toBe(false)
    expect(
      asArray(asRecord(seriesAt(option, 1).markLine).data).map(
        (item) => asRecord(item).yAxis,
      ),
    ).toEqual([80])
  })

  it('一条左轴系列都没有时退到第一条画得出来的，都画不出来就不挂', () => {
    const rightOnly = viewsOf(
      { ...config, [SERIES_ITEMS_KEY]: [{ name: '甲', axis: 'right' }] },
      [ROWS[0]],
    )

    expect(markLineCarrier(rightOnly, true)).toBe(0)
    expect(markLineCarrier(viewsOf(BASE, ROWS, ['error', 'error']), true)).toBe(
      -1,
    )
  })

  it('参考值不是数的那几行整行丢掉，颜色与字号照收', () => {
    const withRefs = {
      ...BASE,
      refLines: [
        { value: 'x' },
        {
          value: 12,
          label: '上限',
          color: 'var(--brand)',
          fontSize: 14,
          lineType: 'solid',
        },
      ],
    }
    const data = asArray(
      asRecord(seriesAt(optionOf(withRefs, viewsOf(BASE, ROWS)), 0).markLine)
        .data,
    )

    expect(data).toHaveLength(1)
    expect(asRecord(asRecord(data[0]).lineStyle).color).toBe('#336699')
    expect(asRecord(asRecord(data[0]).label).fontSize).toBe(14)
  })
})

describe('提示框、标签与缩放条', () => {
  it('提示框逐段转义，抬头是精确到秒的时刻', () => {
    const config = {
      ...BASE,
      [SERIES_ITEMS_KEY]: [{ name: '<b>甲', unit: '℃' }],
    }
    const views = viewsOf(config, [ROWS[0]])
    const formatter = asRecord(optionOf(config, views).tooltip).formatter
    const text = call(formatter, [
      { seriesIndex: 0, value: [1_700_000_000_000, 1.5] },
      { seriesIndex: 9, value: [1_700_000_000_000, 2] },
    ])

    expect(text).toContain('&lt;b&gt;甲：1.5℃')
    expect(text).not.toContain('<b>甲')
    expect(text).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
    expect(call(formatter, [{ seriesIndex: 0, value: 'x' }])).toBe('')
  })

  it('关掉提示框只剩一个 show:false', () => {
    expect(optionOf({ ...BASE, showTooltip: false }, []).tooltip).toEqual({
      show: false,
    })
  })

  it('数值标签缺省关着；开了走这一条自己的单位，且不转义', () => {
    const config = {
      ...BASE,
      [SERIES_ITEMS_KEY]: [{ unit: '&' }],
      showValueLabel: true,
    }
    const views = viewsOf(config, [ROWS[0]])
    const label = asRecord(seriesAt(optionOf(config, views), 0).label)

    expect(asRecord(seriesAt(optionOf(BASE, views), 0).label).show).toBe(false)
    expect(seriesAt(optionOf(BASE, views), 0).showSymbol).toBe(false)
    expect(
      seriesAt(optionOf({ ...BASE, showSymbol: true }, views), 0).showSymbol,
    ).toBe(true)
    expect(call(label.formatter, { value: [1, 2.5] })).toBe('2.5&')
    expect(call(label.formatter, { value: [1, 'x'] })).toBe('')
  })

  it('缩放条按开关出现，出现时给底部让位', () => {
    const zoomed = optionOf({ ...BASE, showDataZoom: true }, [])

    const bare = optionOf(
      { ...BASE, showDataZoom: true, showLegend: false },
      [],
    )

    expect(asArray(zoomed.dataZoom)).toHaveLength(2)
    expect(Number(asRecord(zoomed.grid).bottom)).toBeGreaterThan(
      Number(asRecord(bare.grid).bottom),
    )
    expect('dataZoom' in optionOf(BASE, [])).toBe(false)
  })

  it('滑块摞在图例之上：两者都锚在画布底，不错开就横穿图例的字', () => {
    // ⚠ 落位钉的是共用那一份，真渲染量在 tests/shared/chart/bottomBandSsr.spec.ts
    const band = bottomBand({ legend: true, legendFontSize: 11 })
    const zoomed = optionOf({ ...BASE, showDataZoom: true }, [])

    expect(asRecord(asArray(zoomed.dataZoom)[0]).bottom).toBe(band.zoom)
    expect(asRecord(zoomed.grid).bottom).toBe(band.grid)
    expect(band.zoom).toBeGreaterThan(4)
  })

  it('关掉图例时滑块回到贴底，绘图区少让一条带子', () => {
    const bare = optionOf(
      { ...BASE, showDataZoom: true, showLegend: false },
      [],
    )

    expect(asRecord(asArray(bare.dataZoom)[0]).bottom).toBe(4)
    expect(asRecord(bare.grid).bottom).toBe(34)
  })

  it('旧配置与显式底部图例使用相同留白', () => {
    const legacy = optionOf(BASE, [])
    const bottom = optionOf({ ...BASE, legendPosition: 'bottom' }, [])
    const unknown = optionOf({ ...BASE, legendPosition: 'side' }, [])

    for (const option of [legacy, bottom, unknown]) {
      expect(asRecord(option.legend).bottom).toBe(0)
      expect(asRecord(option.legend)).not.toHaveProperty('top')
      expect(option.grid).toMatchObject({ top: 16, bottom: 26 })
    }
  })

  it('顶部图例按字号留位并释放底部给缩放条', () => {
    const top = { ...BASE, legendPosition: 'top' }
    const defaultFont = optionOf(top, [])
    const zoomed = optionOf(
      { ...top, legendFontSize: 32, showDataZoom: true },
      [],
    )
    const hidden = optionOf(
      { ...top, showLegend: false, showDataZoom: true },
      [],
    )

    expect(defaultFont.grid).toMatchObject({ top: 35, bottom: 6 })
    expect(asRecord(zoomed.legend).top).toBe(0)
    expect(asRecord(zoomed.legend)).not.toHaveProperty('bottom')
    expect(zoomed.grid).toMatchObject({ top: 56, bottom: 34 })
    expect(asRecord(asArray(zoomed.dataZoom)[0]).bottom).toBe(4)
    expect(hidden.legend).toEqual({ show: false })
    expect(hidden.grid).toMatchObject({ top: 16, bottom: 34 })
  })

  it('点某一条线上抛配置里写的名称，不是带去重后缀的图例名', () => {
    const config = { [SERIES_ITEMS_KEY]: [{ name: '甲' }, { name: '甲' }] }
    const views = viewsOf(config, ROWS)

    expect(pickedSeriesValue(views, { seriesIndex: 1 })).toBe('甲')
    expect(pickedSeriesValue(views, { seriesIndex: 9 })).toBe('')
  })
})

/**
 * ⚠ 这一组是前面全部 option 断言都抓不到的那一类：option 完全合法、形状也对，
 * 但交给真 echarts 之后那几条图例根本不会被创建。图例只认「名字等于某条 series 的
 * name」或「名字在该 series 的原始 data 里」这两条路径。
 */
describe('真 echarts 画出来的样子', () => {
  echarts.use([
    LineChart,
    DataZoomComponent,
    GridComponent,
    LegendComponent,
    MarkLineComponent,
    TooltipComponent,
    SVGRenderer,
  ])

  /** 拿真 echarts 跑一次 SSR，回这一帧的 SVG。 */
  function renderSvg(option: Record<string, unknown>): string {
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width: 640,
      height: 360,
    })
    chart.setOption(option)
    const svg = chart.renderToSVGString()
    chart.dispose()
    return svg
  }

  it('大字号顶部图例在启用缩放条时也完整落在绘图区上方', () => {
    const config = {
      ...BASE,
      legendPosition: 'top',
      legendFontSize: 32,
      showDataZoom: true,
    }
    const option = optionOf(config, viewsOf(config, ROWS))
    const svg = renderSvg(option)
    const items = [
      ...svg.matchAll(
        /<path d="M0 (-?[\d.]+)l[\d.]+ 0l0 ([\d.]+)[^"]*" transform="translate\([\d.]+ ([\d.]+)\)"[^>]*ecmeta_ssr_type="legend"/g,
      ),
    ]
    const plotTop = Number(asRecord(option.grid).top)

    expect(items).toHaveLength(2)
    for (const [, offset, height, position] of items) {
      expect(Number(position) + Number(offset) + Number(height)).toBeLessThan(
        plotTop,
      )
    }
  })

  it('时间轴错开的顶部图例在告警按钮左侧保留翻页空间', () => {
    const width = 240
    const pageIconColor = '#123abc'
    const start = 1_700_000_000_000
    const config = {
      ...BASE,
      chartStyle: 'stackedArea',
      legendPosition: 'top',
      [SERIES_ITEMS_KEY]: ['一号', '二号', '三号', '四号'].map((name) => ({
        name: `${name}机组历史测点趋势`,
      })),
    }
    const views = (step: number) =>
      viewsOf(
        config,
        config[SERIES_ITEMS_KEY].map((_, index) => ({
          series: 2,
          seriesPoints: points(start + step * index, 1, 2),
        })),
      )
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width,
      height: 180,
    })
    onTestFinished(() => chart.dispose())
    const aligned = views(0)
    const unaligned = views(60_000)
    const pagerRight = (option: Record<string, unknown>) => {
      chart.setOption(
        { ...option, legend: { ...asRecord(option.legend), pageIconColor } },
        { replaceMerge: ['series', 'legend'] },
      )
      const next = chart
        .getZr()
        .storage.getDisplayList(true)
        .find((item) => asRecord(item.style).fill === pageIconColor)
      if (!next) throw new Error('找不到图例下一页箭头')
      const bounds = next.getBoundingRect().clone()
      const transform = next.getComputedTransform()
      if (transform) bounds.applyTransform(transform)
      return bounds.x + bounds.width
    }

    expect(stackWarningOf(config, aligned)).toBe('')
    expect(stackWarningOf(config, unaligned)).not.toBe('')
    const alignedOption = optionOf(config, aligned)
    const rightWithoutWarning = pagerRight(alignedOption)
    expect(pagerRight(optionOf(config, unaligned))).toBeLessThanOrEqual(
      width - 18,
    )
    expect(pagerRight(alignedOption)).toBe(rightWithoutWarning)
    const bottom = optionOf({ ...config, legendPosition: 'bottom' }, unaligned)
    expect(asRecord(bottom.legend)).not.toHaveProperty('right')
  })

  it('等首帧与取不到的那两条，名字真的画在了图例上', () => {
    const config = {
      [SERIES_ITEMS_KEY]: [
        { name: '进水' },
        { name: '回水' },
        { name: '排气' },
      ],
      showLegend: true,
    }
    const rows = [
      ...ROWS,
      { series: 9, seriesPoints: points(1_700_000_000_000, 7) },
    ]
    const views = viewsOf(config, rows, ['ok', 'pending', 'error'])
    const svg = renderSvg(optionOf(config, views))

    expect(svg).toContain('进水')
    expect(svg).toContain('回水（等待读数）')
    expect(svg).toContain('排气（读取失败）')
  })

  it('把没数的那几条从 option 里剔掉，图例上就一个字都没有了', () => {
    const config = {
      [SERIES_ITEMS_KEY]: [{ name: '进水' }, { name: '回水' }],
      showLegend: true,
    }
    const views = viewsOf(config, ROWS, ['ok', 'error'])
    const option = optionOf(config, views)
    const pruned = {
      ...option,
      series: asArray(option.series).slice(0, 1),
    }

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    expect(renderSvg(pruned)).not.toContain('回水（读取失败）')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '回水（读取失败） series not exists. Legend data should be same with series name or data name.',
    )
  })
})
