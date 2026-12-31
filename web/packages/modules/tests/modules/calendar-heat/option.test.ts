/**
 * @fileoverview 验证日历热力 option 生成器的分块排版、标题状态、色阶端点、日历与矩阵布局、色标、提示框转义及点击取值契约。
 */
import { describe, expect, it } from 'vitest'

import {
  buildMetricViews,
  METRIC_ITEMS_KEY,
  metricFieldKey,
  type MetricView,
} from '../../../src/modules/calendar-heat/days'
import {
  blocksOf,
  buildCalendarOption,
  pickedMetricValue,
  scaleOf,
  titleTextOf,
} from '../../../src/modules/calendar-heat/option'
import { CELL_GAP_MAX } from '../../../src/modules/calendar-heat/options'
import type { ChartTheme } from '../../../src/shared/chart/theme'

// 测试用完整主题色表
const THEME: ChartTheme = {
  palette: ['tone-a', 'tone-b', 'tone-c', 'tone-d', 'tone-e', 'tone-f'],
  text: 'tone-text',
  textMuted: 'tone-muted',
  axisLine: 'tone-axis',
  splitLine: 'tone-split',
  accent: 'tone-accent',
  idle: 'tone-idle',
  tooltipBg: 'tone-bg',
  tooltipBorder: 'tone-border',
}

// 测试用空主题色表
const BARE_THEME: ChartTheme = {
  palette: [],
  text: '',
  textMuted: '',
  axisLine: '',
  splitLine: '',
  accent: '',
  idle: '',
  tooltipBg: '',
  tooltipBorder: '',
}

/**
 * 将未知值安全收窄为普通对象记录。
 * @param value 待转换的未知值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值安全收窄为数组。
 * @param value 待转换的未知值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 调用未知类型的格式化回调并返回字符串结果。
 * @param raw 待调用的回调值
 * @param params 传入回调的参数
 */
function call(raw: unknown, params: unknown): string {
  return typeof raw === 'function'
    ? String((raw as (input: unknown) => unknown)(params))
    : ''
}

// 双指标基础测试配置
const TWO = {
  timezone: 'UTC',
  [METRIC_ITEMS_KEY]: [
    { name: '能耗', unit: 'kWh' },
    { name: '达标率', unit: '%' },
  ],
}

/**
 * 将时间戳与读数二元组转换为序列点数组。
 * @param samples 时间戳与数值二元组列表
 */
function pointsOf(...samples: readonly (readonly [number, number])[]) {
  return samples.map(([at, reading]) => ({ t: at, v: reading }))
}

/**
 * 读取指定索引处的指标视图，越界时抛出错误。
 * @param views 指标视图列表
 * @param index 目标索引
 */
function viewAt(views: readonly MetricView[], index: number): MetricView {
  const view = views[index]
  if (view === undefined) throw new Error(`没有第 ${String(index)} 张`)
  return view
}

const MARCH_5 = Date.UTC(2026, 2, 5) // 示例日期 2026-03-05 UTC
const MARCH_7 = Date.UTC(2026, 2, 7) // 示例日期 2026-03-07 UTC
const APRIL_2 = Date.UTC(2026, 3, 2) // 示例日期 2026-04-02 UTC

/**
 * 构造首项就绪且次项状态可配的双指标视图列表。
 * @param config 模块配置
 * @param second 第二张指标的槽位状态
 */
function viewsOf(
  config: Record<string, unknown> = TWO,
  second: 'ok' | 'pending' | 'error' = 'error',
): MetricView[] {
  return buildMetricViews({
    config,
    rows: [
      {
        series: 40,
        seriesPoints: pointsOf([MARCH_5, 10], [MARCH_7, 40]),
      },
      { series: 60, seriesPoints: pointsOf([APRIL_2, 60]) },
    ],
    slots: {
      [metricFieldKey(0)]: { state: 'ok' },
      [metricFieldKey(1)]: { state: second },
    },
  })
}

/**
 * 构建日历热力图表配置并收窄为记录对象。
 * @param config 模块配置
 * @param views 指标视图列表
 * @param theme 主题色表
 */
function optionOf(
  config: Record<string, unknown>,
  views: readonly MetricView[],
  theme: ChartTheme = THEME,
): Record<string, unknown> {
  return asRecord(buildCalendarOption(config, views, theme))
}

/** 验证多指标块纵向排版及子图标题状态样式。 */
describe('几块的排版与标题', () => {
  /** 验证多块均分高度且色标显示时预留底部空间。 */
  it('几块上下均分，底下有色标时给色标留出位置', () => {
    const bare = blocksOf(2, false)
    const scaled = blocksOf(2, true)

    expect(bare).toHaveLength(2)
    expect(bare[0]?.top).toBe('9%')
    expect(scaled[1]?.top).not.toBe(bare[1]?.top)
  })

  /** 验证块数过多时高度不低于安全下限。 */
  it('挤到算出负高度时按下限收住，不让整块不画', () => {
    expect(blocksOf(9, true)[0]?.height).toBe('8%')
  })

  /** 验证零块输入返回空排版数组。 */
  it('一块也没有时不除以 0', () => {
    expect(blocksOf(0, false)).toEqual([])
  })

  /** 验证标题拼接名称单位及失败原因后缀。 */
  it('标题写名字与单位；取不到的那几张把原因缀在后面', () => {
    const views = viewsOf()

    expect(titleTextOf(viewAt(views, 0))).toBe('能耗 · kWh')
    expect(titleTextOf(viewAt(views, 1))).toContain('读取失败')
  })

  /** 验证无单位时标题不输出多余分隔符。 */
  it('没单位的那张标题上不挂一个空的分隔点', () => {
    const config = { timezone: 'UTC', [METRIC_ITEMS_KEY]: [{ name: '产量' }] }
    const views = buildMetricViews({
      config,
      rows: [{ series: 1, seriesPoints: pointsOf([MARCH_5, 1]) }],
      slots: { [metricFieldKey(0)]: { state: 'ok' } },
    })

    expect(titleTextOf(viewAt(views, 0))).toBe('产量')
  })

  /** 验证异常指标标题应用弱化文字色。 */
  it('逐张标题按块排下去，取不到的那条置灰', () => {
    const titles = asArray(optionOf(TWO, viewsOf()).title)

    expect(titles.map((item) => asRecord(item).text)).toEqual([
      '能耗 · kWh',
      '达标率 · %（读取失败）',
    ])
    expect(
      titles.map((item) => asRecord(asRecord(item).textStyle).color),
    ).toEqual([THEME.text, THEME.textMuted])
  })
})

/** 验证连续色阶上下限自动与手动计算规则。 */
describe('色阶端点', () => {
  /** 验证上下限均留空时取数据极值。 */
  it('两个都留空时按取回的数据自动定', () => {
    expect(scaleOf({}, viewsOf())).toEqual({ min: 10, max: 40 })
  })

  /** 验证显式配置上下限时优先使用配置值。 */
  it('两个都填了就照填的来，跟数据无关', () => {
    expect(scaleOf({ minValue: 0, maxValue: 100 }, viewsOf())).toEqual({
      min: 0,
      max: 100,
    })
  })

  /** 验证上下限倒置时自动交换为有序区间。 */
  it('填反了按小的那个当下限，不报错也不留空', () => {
    expect(scaleOf({ minValue: 100, maxValue: 0 }, [])).toEqual({
      min: 0,
      max: 100,
    })
  })

  /** 验证仅配置单边端点时另一端由数据补齐。 */
  it('只填一头时另一头按数据补', () => {
    expect(scaleOf({ minValue: 0 }, viewsOf())).toEqual({ min: 0, max: 40 })
    expect(scaleOf({ maxValue: 5 }, viewsOf())).toEqual({ min: 5, max: 10 })
  })

  /** 验证无数据且未配置端点时返回 null。 */
  it('一格都没有且没填死时给 null，交给上面决定不画色标', () => {
    expect(scaleOf({}, [])).toBeNull()
  })

  /** 验证显式零值端点与未配置状态可区分。 */
  it('填了 0 与留空分得开', () => {
    expect(scaleOf({ minValue: 0, maxValue: 0 }, [])).toEqual({
      min: 0,
      max: 0,
    })
  })
})

/** 验证日历坐标布局、标签语言与格缝约束。 */
describe('日历铺法', () => {
  /** 验证每张指标独立建立日历坐标并共享并集跨度。 */
  it('每一张都有自己的日历坐标，跨度是各张的并集', () => {
    const option = optionOf(TWO, viewsOf(TWO, 'ok'))
    const calendars = asArray(option.calendar)

    expect(calendars).toHaveLength(2)
    expect(asRecord(calendars[0]).range).toEqual(['2026-03-05', '2026-04-02'])
    expect(asRecord(calendars[1]).range).toEqual(['2026-03-05', '2026-04-02'])
  })

  /** 验证失败指标保留日历坐标并使用空数据数组。 */
  it('取不到的那张坐标照建、格子给空数组，屏上因此看得出位置', () => {
    const option = optionOf(TWO, viewsOf())
    const series = asArray(option.series)

    expect(asArray(option.calendar)).toHaveLength(2)
    expect(asArray(asRecord(series[0]).data)).toHaveLength(2)
    expect(asArray(asRecord(series[1]).data)).toEqual([])
  })

  /** 验证各系列按索引绑定对应日历坐标系。 */
  it('格子挂在自己那块日历上，序号一一对应', () => {
    const series = asArray(optionOf(TWO, viewsOf()).series)

    expect(series.map((item) => asRecord(item).calendarIndex)).toEqual([0, 1])
    expect(series.map((item) => asRecord(item).coordinateSystem)).toEqual([
      'calendar',
      'calendar',
    ])
  })

  /** 验证日历数据点格式为日期与读数二元组。 */
  it('一格就是一对「日期 + 读数」', () => {
    const series = asArray(optionOf(TWO, viewsOf()).series)

    expect(asArray(asRecord(series[0]).data)).toEqual([
      ['2026-03-05', 10],
      ['2026-03-07', 40],
    ])
  })

  /** 验证月份与星期标签使用固定中文数组。 */
  it('月名与星期名写死成数组，不交给 echarts 按 locale 挑', () => {
    const calendar = asRecord(asArray(optionOf(TWO, viewsOf()).calendar)[0])

    expect(asArray(asRecord(calendar.monthLabel).nameMap)).toHaveLength(12)
    expect(asArray(asRecord(calendar.dayLabel).nameMap)[0]).toBe('日')
    expect(asRecord(calendar.yearLabel).show).toBe(false)
  })

  /** 验证格缝宽度钳制在合法配置区间内。 */
  it('格缝夹到可配区间里，手编的配置绕不过去', () => {
    const wide = optionOf({ ...TWO, cellGap: 99 }, viewsOf())
    const negative = optionOf({ ...TWO, cellGap: -5 }, viewsOf())

    expect(
      asRecord(asRecord(asArray(wide.series)[0]).itemStyle).borderWidth,
    ).toBe(CELL_GAP_MAX)
    expect(
      asRecord(asRecord(asArray(negative.series)[0]).itemStyle).borderWidth,
    ).toBe(0)
  })

  /** 验证缺少分隔线颜色时省略描边色字段。 */
  it('取不到分隔线色时连描边色一起省掉，不写空串', () => {
    const style = asRecord(
      asRecord(asArray(optionOf(TWO, viewsOf(), BARE_THEME).series)[0])
        .itemStyle,
    )

    expect('borderColor' in style).toBe(false)
  })
})

/** 验证矩阵布局直角坐标与数据映射结构。 */
describe('矩阵铺法', () => {
  const MATRIX = { ...TWO, chartStyle: 'matrix' }

  /** 验证矩阵布局为每张指标创建直角坐标系与日期年月轴。 */
  it('一块一套直角坐标，横轴几号、纵轴年月', () => {
    const option = optionOf(MATRIX, viewsOf(MATRIX, 'ok'))

    expect(asArray(option.grid)).toHaveLength(2)
    expect(asArray(asRecord(asArray(option.xAxis)[0]).data)).toHaveLength(31)
    expect(asArray(asRecord(asArray(option.yAxis)[0]).data)).toEqual([
      '2026-03',
      '2026-04',
    ])
    expect(option.calendar).toBeUndefined()
  })

  /** 验证矩阵数据点按日索引、年月索引与读数编码。 */
  it('一格是「几号、第几个年月、读数」，年月按升序排', () => {
    const series = asArray(optionOf(MATRIX, viewsOf(MATRIX, 'ok')).series)

    expect(asArray(asRecord(series[0]).data)).toEqual([
      [4, 0, 10],
      [6, 0, 40],
    ])
    expect(asArray(asRecord(series[1]).data)).toEqual([[1, 1, 60]])
  })

  /** 验证各系列绑定各自对应的直角坐标系索引。 */
  it('格子挂在自己那套坐标上，序号一一对应', () => {
    const series = asArray(optionOf(MATRIX, viewsOf(MATRIX, 'ok')).series)

    expect(series.map((item) => asRecord(item).xAxisIndex)).toEqual([0, 1])
    expect(series.map((item) => asRecord(item).yAxisIndex)).toEqual([0, 1])
  })
})

/** 验证连续色标生成与无色主题降级行为。 */
describe('色标', () => {
  /** 验证色阶模式切换产生不同的色标色带。 */
  it('有数就画一条连续色标，档位跟着色阶那个下拉走', () => {
    const sequential = asRecord(optionOf(TWO, viewsOf()).visualMap)
    const diverging = asRecord(
      optionOf({ ...TWO, colorScale: 'diverging' }, viewsOf()).visualMap,
    )

    expect(sequential.type).toBe('continuous')
    expect(sequential.min).toBe(10)
    expect(asRecord(sequential.inRange).color).not.toEqual(
      asRecord(diverging.inRange).color,
    )
  })

  /** 验证无可用主题色时省略 inRange 字段。 */
  it('一个色都派生不出时不写 inRange，不自己补一套默认色', () => {
    const option = optionOf(TWO, viewsOf(), BARE_THEME)

    expect(asRecord(option.visualMap).inRange).toBeUndefined()
  })
})

/** 验证无可用指标视图时的最小图表配置输出。 */
describe('一天都没取到的那一帧', () => {
  /** 验证无数据时不输出坐标、系列、标题与色标。 */
  it('连坐标都不建：日历的横轴是真实日期，没有日期就没有轴', () => {
    const option = optionOf(TWO, [])

    expect(option.calendar).toBeUndefined()
    expect(option.series).toBeUndefined()
    expect(option.title).toBeUndefined()
    expect(option.visualMap).toBeUndefined()
  })

  /** 验证空视图配置仍保留透明背景。 */
  it('背景仍然是透明的，卡片框那层底不被盖住', () => {
    expect(optionOf(TWO, []).backgroundColor).toBe('transparent')
  })
})

/** 验证提示框格式、转义安全与点击交互值提取。 */
describe('提示框与点击', () => {
  /** 验证日历布局提示框包含日期、指标名与带单位读数。 */
  it('日历铺法上报得出日期、名字与带单位的读数', () => {
    const tooltip = asRecord(optionOf(TWO, viewsOf()).tooltip)
    const text = call(tooltip.formatter, {
      seriesIndex: 0,
      value: ['2026-03-07', 40],
    })

    expect(text).toContain('2026-03-07')
    expect(text).toContain('能耗')
    expect(text).toContain('40kWh')
  })

  /** 验证矩阵布局提示框正确还原完整日期字符串。 */
  it('矩阵铺法上把「几号 + 年月」拼回一个日期', () => {
    const config = { ...TWO, chartStyle: 'matrix' }
    const tooltip = asRecord(optionOf(config, viewsOf(config, 'ok')).tooltip)

    expect(
      call(tooltip.formatter, { seriesIndex: 1, value: [1, 1, 60] }),
    ).toContain('2026-04-02')
  })

  /** 验证提示框对指标名与单位执行 HTML 转义。 */
  it('拼进去的自由输入逐段转义，只读访客悬停才不中招', () => {
    const config = {
      timezone: 'UTC',
      [METRIC_ITEMS_KEY]: [{ name: '<img>', unit: '&' }],
    }
    const views = buildMetricViews({
      config,
      rows: [{ series: 1, seriesPoints: pointsOf([MARCH_5, 1]) }],
      slots: { [metricFieldKey(0)]: { state: 'ok' } },
    })
    const tooltip = asRecord(optionOf(config, views).tooltip)
    const text = call(tooltip.formatter, {
      seriesIndex: 0,
      value: ['2026-03-05', 1],
    })

    expect(text).toContain('&lt;img&gt;')
    expect(text).not.toContain('<img>')
  })

  /** 验证无法识别的参数返回空提示文本。 */
  it('认不出的那一格提示框给空串，不画一行「undefined」', () => {
    const tooltip = asRecord(optionOf(TWO, viewsOf()).tooltip)

    expect(call(tooltip.formatter, { seriesIndex: 9 })).toBe('')
  })

  /** 验证关闭提示框时仅输出 show:false。 */
  it('关掉提示框那一档只留一个 show:false，不留一份死的 formatter', () => {
    const tooltip = asRecord(
      optionOf({ ...TWO, showTooltip: false }, viewsOf()).tooltip,
    )

    expect(tooltip).toEqual({ show: false })
  })

  /** 验证点击网格返回所属指标原始配置名称。 */
  it('点某一格上抛那张日历配置里的名称，不是带后缀的标题', () => {
    const views = viewsOf()

    expect(pickedMetricValue(views, { seriesIndex: 1 })).toBe('达标率')
    expect(pickedMetricValue(views, { seriesIndex: 9 })).toBe('')
    expect(pickedMetricValue(views, null)).toBe('')
  })
})
