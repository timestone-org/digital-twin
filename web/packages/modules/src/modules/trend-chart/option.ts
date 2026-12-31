/** @fileoverview 将趋势系列视图与配置组装为 ECharts 趋势图选项，包含坐标轴、图例、提示框、参考线与缩放条。 */
import {
  animationOpts,
  areaFade,
  bottomBand,
  cartesianGrid,
  dataZoomSlider,
  escapeHtml,
  legendStyle,
  linearGradient,
  markLineRef,
  resolvePalette,
  tooltipStyle,
  TRANSPARENT_BG,
  valueAxis,
  valueText,
  type BottomBand,
  type ColorResolver,
  type MarkLineRef,
  type OptionFragment,
} from '../../shared/chart/chartKit'
import type { ECOption } from '../../shared/chart/echarts'
import {
  resolveColor,
  seriesColor,
  withColor,
  type ChartTheme,
} from '../../shared/chart/theme'
import {
  readArray,
  readBoolean,
  readEnum,
  readLooseNumber,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import {
  AREA_STYLES,
  SPAN_DAY_MS,
  SPAN_SECOND_LIMIT_MS,
  SPAN_YEAR_MS,
  TREND_AXIS_GAP,
  TREND_LEGEND_POSITION_VALUES,
  TREND_LINE_TYPE_VALUES,
  TREND_LINE_WIDTH,
  TREND_STYLE_VALUES,
  type TrendStyle,
} from './options'
import { spanOf, type SeriesView } from './series'

const LABEL_FONT_SIZE = 11 // 图例与刻度默认字号
const TOP_LEGEND_SPACING = 24 // 顶部图例与绘图区间距
const STACK_NOTICE_INSET = 24 // 右上角堆叠提示预留边距

/** 图例显示位置或隐藏状态。 */
type LegendPlacement = (typeof TREND_LEGEND_POSITION_VALUES)[number] | 'hidden'

const JOIN = '：' // 提示框名称与读数分隔符
const STACK_NAME = 'trend' // 堆叠面积系列共用组名

export const TREND_STACK_UNALIGNED_TEXT = '时间轴未对齐，当前按独立面积曲线显示' // 时间轴未对齐提示文案

/**
 * 将数字补齐为两位字符串。
 * @param value 待格式化数值
 */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 格式化本地日期文本（YYYY-MM-DD）。
 * @param at 日期对象
 */
function dayText(at: Date): string {
  return `${String(at.getFullYear())}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`
}

/**
 * 格式化本地时间文本（HH:mm 或 HH:mm:ss）。
 * @param at 日期对象
 * @param seconds 是否包含秒
 */
function clockText(at: Date, seconds: boolean): string {
  const base = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`
  return seconds ? `${base}:${pad2(at.getSeconds())}` : base
}

/**
 * 按曲线时间跨度生成本地时间轴刻度格式化函数。
 * @param span 全部曲线的时间跨度（毫秒）
 */
export function tickFormatter(span: number): (value: number) => string {
  return (value: number) => {
    const at = new Date(value)
    if (span < SPAN_SECOND_LIMIT_MS) return clockText(at, true)
    if (span < SPAN_DAY_MS) return clockText(at, false)
    if (span < SPAN_YEAR_MS) {
      return `${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${clockText(at, false)}`
    }
    return dayText(at)
  }
}

/**
 * 格式化精确到秒的提示框时间戳文本。
 * @param value UTC 毫秒时间戳
 */
function stampText(value: number): string {
  const at = new Date(value)
  return `${dayText(at)} ${clockText(at, true)}`
}

/**
 * 提取非空轴名称配置。
 * @param raw 原始轴名配置
 */
function axisName(raw: unknown): { name?: string } {
  const text = readTrimmedText(raw)
  return text === '' ? {} : { name: text }
}

/**
 * 读取图表事件参数中的系列索引。
 * @param params 图表回调参数
 */
function seriesIndexOf(params: unknown): number {
  return readNumber(readRecord(params).seriesIndex, -1)
}

/**
 * 解析单条系列的显示颜色，固定色优先于色板。
 * @param view 系列视图数据
 * @param palette 已解析色板
 * @param resolve 颜色变量解析函数
 */
function colorOf(
  view: SeriesView,
  palette: readonly string[],
  resolve: ColorResolver,
): string {
  return resolveColor(view.color, resolve) || seriesColor(palette, view.index)
}

/**
 * 将系列采样点转换为时间轴坐标对数组。
 * @param view 系列视图数据
 */
function pairsOf(view: SeriesView): [number, number][] {
  return view.points.map((point) => [point.t, point.v])
}

/**
 * 判断可绘制系列的时间戳是否完全对齐。
 * @param views 全部系列视图
 */
function hasAlignedStack(views: readonly SeriesView[]): boolean {
  const drawable = views.filter(
    (view) => view.state === 'ok' && view.points.length > 0,
  )
  const first = drawable[0]?.points ?? []
  return drawable.every(
    (view) =>
      view.points.length === first.length &&
      view.points.every((point, index) => point.t === first[index]?.t),
  )
}

/**
 * 在堆叠面积模式时间轴未对齐时返回提示文案。
 * @param config 模块配置
 * @param views 全部系列视图
 */
export function stackWarningOf(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
): string {
  const style = readEnum(config.chartStyle, TREND_STYLE_VALUES, 'line')
  return style === 'stackedArea' && !hasAlignedStack(views)
    ? TREND_STACK_UNALIGNED_TEXT
    : ''
}

/**
 * 生成面积填充样式配置，非面积模式返回空。
 * @param config 模块配置
 * @param color 系列主色
 * @param resolve 颜色变量解析函数
 * @param style 趋势图画法
 */
function areaStyleOf(
  config: Record<string, unknown>,
  color: string,
  resolve: ColorResolver,
  style: TrendStyle,
): OptionFragment | undefined {
  if (!AREA_STYLES.includes(style)) return undefined
  const opacity = readNumber(config.areaOpacity, 0.18)
  if (!readBoolean(config.areaGradient, false)) {
    return { ...withColor(color), opacity }
  }
  const to = resolveColor(readText(config.areaGradientTo), resolve)
  const fade =
    to === ''
      ? areaFade(color, readNumber(config.areaTopAlpha, 0.3))
      : linearGradient([
          [0, color],
          [1, to],
        ])
  return fade === undefined
    ? { ...withColor(color), opacity }
    : { color: fade, opacity }
}

/** 单次构建趋势图共享的布局与配色上下文。 */
interface TrendLayout {
  style: TrendStyle
  theme: ChartTheme
  dualAxis: boolean
  stackAligned: boolean
  resolve: ColorResolver
  colorOf: (view: SeriesView) => string
}

/**
 * 计算系列绑定的值轴索引。
 * @param view 系列视图数据
 * @param dualAxis 是否启用双轴
 */
function axisIndexOf(view: SeriesView, dualAxis: boolean): number {
  return dualAxis && view.axis === 'right' ? 1 : 0
}

/**
 * 构建单条折线或面积系列配置。
 * @param config 模块配置
 * @param view 系列视图数据
 * @param layout 布局与配色上下文
 */
function lineSeries(
  config: Record<string, unknown>,
  view: SeriesView,
  layout: TrendLayout,
): OptionFragment {
  const color = layout.colorOf(view)
  const drawable = view.state === 'ok'
  const area = areaStyleOf(config, color, layout.resolve, layout.style)
  return {
    type: 'line',
    name: view.legendName,
    yAxisIndex: axisIndexOf(view, layout.dualAxis),
    data: drawable ? pairsOf(view) : [],
    smooth:
      layout.style === 'smooth' ||
      (area !== undefined && config.areaSmooth === true),
    ...(layout.style === 'step' ? { step: 'end' } : {}),
    ...(layout.style === 'stackedArea' && layout.stackAligned
      ? { stack: STACK_NAME }
      : {}),
    ...(area === undefined ? {} : { areaStyle: area }),
    connectNulls: false,
    showSymbol: readBoolean(config.showSymbol, false),
    symbolSize: readNumber(config.symbolSize, 6),
    lineStyle: {
      type: view.lineType,
      width: TREND_LINE_WIDTH,
      ...withColor(color),
    },
    itemStyle: { ...withColor(color) },
    label: readBoolean(config.showValueLabel, false)
      ? {
          show: true,
          position: 'top',
          fontSize: readNumber(config.labelFontSize, LABEL_FONT_SIZE),
          ...withColor(layout.theme.textMuted),
          formatter: labelFormatter(view),
        }
      : { show: false },
  }
}

/**
 * 生成数据点数值标签格式化函数。
 * @param view 系列视图数据
 */
function labelFormatter(view: SeriesView): (params: unknown) => string {
  return (params: unknown) => {
    const raw = readArray(readRecord(params).value)[1]
    return typeof raw === 'number'
      ? valueText(raw, view.precision, view.unit)
      : ''
  }
}

/**
 * 构建时间轴配置。
 * @param config 模块配置
 * @param theme 当前图表主题
 * @param span 全部曲线的时间跨度（毫秒）
 */
function timeAxis(
  config: Record<string, unknown>,
  theme: ChartTheme,
  span: number,
): OptionFragment {
  const gap = readBoolean(config.boundaryGap, false)
  return {
    type: 'time',
    splitNumber: Math.max(
      2,
      Math.min(16, Math.round(readNumber(config.timeSplits, 6))),
    ),
    ...axisName(config.xAxisName),
    boundaryGap: gap ? [TREND_AXIS_GAP, TREND_AXIS_GAP] : [0, 0],
    axisLabel: {
      fontSize: readNumber(config.axisLabelFontSize, LABEL_FONT_SIZE),
      ...withColor(theme.textMuted),
      formatter: tickFormatter(span),
      hideOverlap: true,
    },
    axisLine: theme.cockpit
      ? { show: false }
      : { lineStyle: { ...withColor(theme.axisLine) } },
    axisTick: { show: false },
    splitLine: readBoolean(config.showTimeGrid, false)
      ? { show: true, lineStyle: withColor(theme.splitLine) }
      : { show: false },
    nameTextStyle: {
      fontSize: readNumber(config.axisNameFontSize, LABEL_FONT_SIZE),
      ...withColor(theme.textMuted),
    },
  }
}

/**
 * 构建一到两根值轴配置。
 * @param config 模块配置
 * @param theme 当前图表主题
 * @param dualAxis 是否启用双轴
 * @param refs 需并入轴量程的参考线范围
 */
function valueAxes(
  config: Record<string, unknown>,
  theme: ChartTheme,
  dualAxis: boolean,
  refs: RefExtent | null,
): OptionFragment[] {
  const precision = readNumber(config.precision, 2)
  const shared = {
    scale: readBoolean(config.yScale, true),
    labelFontSize: readNumber(config.axisLabelFontSize, LABEL_FONT_SIZE),
    nameFontSize: readNumber(config.axisNameFontSize, LABEL_FONT_SIZE),
    axisLabelFormatter: (value: number) => valueText(value, precision),
  }
  /**
   * 为指定值轴提取需并入量程的参考线上下界。
   * @param axis 值轴索引
   */
  const extentOf = (axis: number) =>
    refs?.axis === axis ? { dataMin: refs.min, dataMax: refs.max } : {}
  const left = valueAxis(theme, {
    ...shared,
    ...axisName(config.yAxisName),
    ...extentOf(0),
  })
  if (!dualAxis) return [left]
  return [
    left,
    valueAxis(theme, {
      ...shared,
      ...axisName(config.rightAxisName),
      ...extentOf(1),
      splitLine: false,
    }),
  ]
}

/** 参考线所属值轴与数值上下界。 */
interface RefExtent {
  axis: number
  min: number
  max: number
}

/**
 * 计算参考线所属值轴的量程范围。
 * @param config 模块配置
 * @param views 全部系列视图
 * @param layout 布局与配色上下文
 */
function refExtentOf(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
  layout: TrendLayout,
): RefExtent | null {
  const refs = refLinesOf(config, layout.resolve)
  const carrier = views[markLineCarrier(views, layout.dualAxis)]
  if (refs.length === 0 || carrier === undefined) return null
  const marks = refs.map((ref) => ref.value)
  return {
    axis: axisIndexOf(carrier, layout.dualAxis),
    min: Math.min(...marks),
    max: Math.max(...marks),
  }
}

/**
 * 构建图例项名称与状态配色列表。
 * @param views 全部系列视图
 * @param theme 当前图表主题
 * @param layout 布局与配色上下文
 */
function legendData(
  views: readonly SeriesView[],
  theme: ChartTheme,
  layout: TrendLayout,
): OptionFragment[] {
  return views.map((view) => ({
    name: view.legendName,
    textStyle: {
      ...withColor(view.state === 'error' ? theme.textMuted : theme.text),
    },
    itemStyle: {
      ...withColor(
        view.state === 'ok' ? layout.colorOf(view) : theme.textMuted,
      ),
    },
  }))
}

/**
 * 从配置中解析有效的参考线定义列表。
 * @param config 模块配置
 * @param resolve 颜色变量解析函数
 */
function refLinesOf(
  config: Record<string, unknown>,
  resolve: ColorResolver,
): MarkLineRef[] {
  const found: MarkLineRef[] = []
  for (const raw of readArray(config.refLines)) {
    const row = readRecord(raw)
    const value = readLooseNumber(row.value)
    if (value === null) continue
    const color = resolveColor(readTrimmedText(row.color), resolve)
    const size = readLooseNumber(row.fontSize)
    found.push({
      value,
      label: readTrimmedText(row.label),
      ...(color === '' ? {} : { color }),
      lineType: readEnum(row.lineType, TREND_LINE_TYPE_VALUES, 'dashed'),
      ...(size === null ? {} : { fontSize: size }),
    })
  }
  return found
}

/**
 * 选择承载参考线的系列索引，优先选择左轴首个可绘制系列。
 * @param views 全部系列视图
 * @param dualAxis 是否启用双轴
 */
export function markLineCarrier(
  views: readonly SeriesView[],
  dualAxis: boolean,
): number {
  const left = views.findIndex(
    (view) => axisIndexOf(view, dualAxis) === 0 && view.state === 'ok',
  )
  if (left >= 0) return left
  const drawn = views.findIndex((view) => view.state === 'ok')
  return drawn >= 0 ? drawn : -1
}

/**
 * 生成汇总同一时刻各系列读数的提示框格式化函数。
 * @param views 全部系列视图
 */
function tooltipFormatter(
  views: readonly SeriesView[],
): (params: unknown) => string {
  return (params: unknown) => {
    const rows = readArray(params)
    const first = readRecord(rows[0])
    const stamp = readArray(first.value)[0]
    const head = typeof stamp === 'number' ? stampText(stamp) : ''
    const lines = rows.map((row) => {
      const view = views[seriesIndexOf(row)]
      const raw = readArray(readRecord(row).value)[1]
      if (view === undefined || typeof raw !== 'number') return ''
      const text = valueText(raw, view.precision, view.unit)
      return `${escapeHtml(view.legendName)}${JOIN}${escapeHtml(text)}`
    })
    return [escapeHtml(head), ...lines.filter((line) => line !== '')].join(
      '<br/>',
    )
  }
}

/**
 * 提取点击系列图元时用于联动上抛的配置名称。
 * @param views 全部系列视图
 * @param params 图表点击回调参数
 */
export function pickedSeriesValue(
  views: readonly SeriesView[],
  params: unknown,
): string {
  return views[seriesIndexOf(params)]?.emitValue ?? ''
}

/**
 * 构建全部趋势系列并将参考线挂载到目标系列。
 * @param config 模块配置
 * @param views 全部系列视图
 * @param layout 布局与配色上下文
 */
function trendSeries(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
  layout: TrendLayout,
): OptionFragment[] {
  const refs = refLinesOf(config, layout.resolve)
  const carrier =
    refs.length === 0 ? -1 : markLineCarrier(views, layout.dualAxis)
  return views.map((view, index) => {
    const base = lineSeries(config, view, layout)
    return index === carrier
      ? { ...base, markLine: markLineRef(layout.theme, refs) }
      : base
  })
}

/**
 * 计算为图例和缩放条预留边距的绘图区配置。
 * @param legendPlacement 图例位置或隐藏状态
 * @param showZoom 是否显示缩放条
 * @param band 底部留白布局参数
 * @param legendFontSize 图例字号
 */
function gridOf(
  legendPlacement: LegendPlacement,
  showZoom: boolean,
  band: BottomBand,
  legendFontSize: number,
): OptionFragment {
  return cartesianGrid({
    legend: legendPlacement === 'bottom',
    ...(legendPlacement === 'top'
      ? { top: Math.max(0, Math.round(legendFontSize)) + TOP_LEGEND_SPACING }
      : {}),
    ...(showZoom ? { bottom: band.grid } : {}),
  })
}

/**
 * 构建提示框配置。
 * @param config 模块配置
 * @param views 全部系列视图
 * @param theme 当前图表主题
 */
function tooltipOf(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
  theme: ChartTheme,
): OptionFragment {
  if (!readBoolean(config.showTooltip, true)) return { show: false }
  return {
    trigger: 'axis',
    ...tooltipStyle(theme, {
      fontSize: readNumber(config.tooltipFontSize, 12),
    }),
    formatter: tooltipFormatter(views),
  }
}

/**
 * 构建图例配置。
 * @param views 全部系列视图
 * @param layout 布局与配色上下文
 * @param legendPlacement 图例位置或隐藏状态
 * @param fontSize 图例字号
 */
function legendOf(
  views: readonly SeriesView[],
  layout: TrendLayout,
  legendPlacement: LegendPlacement,
  fontSize: number,
): OptionFragment {
  if (legendPlacement === 'hidden') return { show: false }
  const top = legendPlacement === 'top'
  return legendStyle(layout.theme, {
    data: legendData(views, layout.theme, layout),
    fontSize,
    ...(top ? { top: 0 } : {}),
    ...(top && !layout.stackAligned ? { right: STACK_NOTICE_INSET } : {}),
  })
}

/**
 * 构建完整的趋势图选项。
 * @param config 模块配置
 * @param views 全部系列视图
 * @param theme 当前图表主题
 * @param resolve 颜色变量解析函数
 */
export function buildTrendOption(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
  theme: ChartTheme,
  resolve: ColorResolver,
): ECOption {
  const palette = resolvePalette(config, theme, resolve)
  const legendPlacement = readBoolean(config.showLegend, true)
    ? readEnum(config.legendPosition, TREND_LEGEND_POSITION_VALUES, 'bottom')
    : 'hidden'
  const showZoom = readBoolean(config.showDataZoom, false)
  const dualAxis = views.some((view) => view.axis === 'right')
  const legendFontSize = readNumber(config.legendFontSize, LABEL_FONT_SIZE)
  const band = bottomBand({
    legend: legendPlacement === 'bottom',
    legendFontSize,
  })
  const style = readEnum(config.chartStyle, TREND_STYLE_VALUES, 'line')
  const stackAligned = stackWarningOf(config, views) === ''
  const layout: TrendLayout = {
    style,
    theme,
    dualAxis,
    stackAligned,
    resolve,
    colorOf: (view: SeriesView) => colorOf(view, palette, resolve),
  }
  return {
    ...TRANSPARENT_BG,
    ...animationOpts(config),
    grid: gridOf(legendPlacement, showZoom, band, legendFontSize),
    tooltip: tooltipOf(config, views, theme),
    legend: legendOf(views, layout, legendPlacement, legendFontSize),
    xAxis: timeAxis(config, theme, spanOf(views)),
    yAxis: valueAxes(
      config,
      theme,
      dualAxis,
      refExtentOf(config, views, layout),
    ),
    ...(showZoom
      ? {
          dataZoom: dataZoomSlider(theme, { xAxisIndex: 0, bottom: band.zoom }),
        }
      : {}),
    series: trendSeries(config, views, layout),
  }
}
