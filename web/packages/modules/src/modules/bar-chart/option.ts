/**
 * @fileoverview 对比柱图渲染配置构建器，将数据视图转换为图表选项。
 */
import {
  animationOpts,
  bottomBand,
  cartesianGrid,
  categoryAxis,
  dataZoomSlider,
  escapeHtml,
  legendStyle,
  linearGradient,
  markLineRef,
  resolvePalette,
  tooltipStyle,
  TRANSPARENT_BG,
  valueAxis,
  type ColorResolver,
  type MarkLineRef,
  type OptionFragment,
} from '../../shared/chart/chartKit'
import type { ECOption } from '../../shared/chart/echarts'
import {
  resolveColor,
  seriesColor,
  withAlpha,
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
import { NO_DATA } from '../../shared/format'
import {
  cellText,
  readBarFormat,
  shareText,
  stackKeyOf,
  type BarChartView,
  type BarFormat,
  type BarItem,
  type BarSeriesView,
} from './bars'
import {
  BAR_RADIUS_DEFAULT,
  BAR_RADIUS_MAX,
  BAR_RADIUS_MIN,
  BAR_SHAPE_VALUES,
  BAR_STYLE_VALUES,
  BAR_WIDTH_MAX,
  BAR_WIDTH_MIN,
  type BarAxis,
  type BarStyle,
} from './options'

const LIVE_STACK = '__live__' // 实时模式柱体共用堆叠键

// 峰形柱体矢量路径
const PEAK_SYMBOL = 'path://M0 100 C22 98 36 85 50 0 C64 85 78 98 100 100 Z'

const PERCENT_MAX = 100 // 百分比模式数值轴上限

const JOIN = ' · ' // 提示框读数与占比分隔符

const LINE_TYPES = ['solid', 'dashed', 'dotted'] as const // 参考线合法线型

// 值轴刻度格式化占位配置
const AXIS_ITEM: BarItem = {
  name: '',
  unit: '',
  precision: null,
  color: '',
  stack: '',
  plot: 'bar',
  axis: 'left',
}

/**
 * 将数值限制在闭区间内。
 * @param value 原始数值
 * @param low 下限
 * @param high 上限
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/** 图表几何布局与格式化上下文。 */
interface BarLayout {
  /** 图表样式模式。 */
  style: BarStyle
  /** 是否使用峰形柱体。 */
  peak: boolean
  /** 是否为横向条形图。 */
  horizontal: boolean
  /** 是否为百分比堆叠模式。 */
  percent: boolean
  /** 是否为正负对称模式。 */
  diverging: boolean
  /** 模块级数值格式。 */
  format: BarFormat
  /** 是否存在绑定右轴的数据组。 */
  hasRight: boolean
  /** 渐变末端色。 */
  gradientTo: string
  /** 获取数据组渲染颜色。 */
  colorOf: (series: BarSeriesView) => string
  /** 主题颜色变量解析函数。 */
  resolve: ColorResolver
}

/**
 * 解析数据组颜色，优先使用固定色。
 * @param series 数据组视图
 * @param palette 已解析色板
 * @param resolve 颜色解析函数
 */
function colorOf(
  series: BarSeriesView,
  palette: readonly string[],
  resolve: ColorResolver,
): string {
  return (
    resolveColor(series.item.color, resolve) ||
    seriesColor(palette, series.index)
  )
}

/**
 * 判断数据组是否存在可绘制的非空数值。
 * @param series 数据组视图
 */
function isDrawable(series: BarSeriesView): boolean {
  return series.data.some((value) => value !== null)
}

/**
 * 判断数据组在当前布局下是否绘制百分比占比。
 * @param series 数据组视图
 * @param layout 布局上下文
 */
function drawsShare(series: BarSeriesView, layout: BarLayout): boolean {
  return layout.percent && series.item.plot !== 'line'
}

/**
 * 获取数据组在当前布局下对应的堆叠键。
 * @param series 数据组视图
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function stackOf(
  series: BarSeriesView,
  view: BarChartView,
  layout: BarLayout,
): string {
  if (series.item.plot === 'line' || layout.peak) return ''
  if (view.source === 'live') return LIVE_STACK
  if (layout.style === 'stacked' || layout.percent) {
    return stackKeyOf(series.item)
  }
  return series.item.stack
}

/**
 * 生成柱体纯色或渐变填充样式。
 * @param color 主色值
 * @param config 模块配置
 * @param layout 布局上下文
 */
function barFill(
  color: string,
  config: Record<string, unknown>,
  layout: BarLayout,
): OptionFragment | string {
  if (!readBoolean(config.barGradient, false) || color === '') return color
  const alpha = clamp(readNumber(config.barTopAlpha, 0.45), 0, 1)
  const derived = withAlpha(color, alpha)
  const faded = layout.gradientTo || derived
  if (faded === '' || faded === color) return color
  const stops: [number, string][] = layout.horizontal
    ? [
        [0, color],
        [1, faded],
      ]
    : [
        [0, faded],
        [1, color],
      ]
  return linearGradient(stops, layout.horizontal ? 'h' : 'v')
}

/**
 * 创建数据标签文案格式化函数。
 * @param series 数据组视图
 * @param layout 布局上下文
 */
function labelFormatter(
  series: BarSeriesView,
  layout: BarLayout,
): (params: { value: unknown }) => string {
  return (params: { value: unknown }) => {
    const value = params.value
    if (typeof value !== 'number' || !Number.isFinite(value)) return ''
    return drawsShare(series, layout)
      ? shareText(value)
      : cellText(value, series.item, layout.format)
  }
}

/**
 * 生成系列数据项列表并为负值配置标签方向。
 * @param series 数据组视图
 * @param layout 布局上下文
 * @param showLabel 是否显示数值标签
 */
function seriesData(
  series: BarSeriesView,
  layout: BarLayout,
  showLabel: boolean,
): unknown[] {
  const column = drawsShare(series, layout) ? series.shares : series.data
  const negative = layout.horizontal ? 'left' : 'bottom'
  return column.map((value) =>
    showLabel && value !== null && value < 0
      ? { value, label: { position: negative } }
      : value,
  )
}

/**
 * 构建系列数值标签配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param series 数据组视图
 * @param layout 布局上下文
 */
function seriesLabel(
  config: Record<string, unknown>,
  theme: ChartTheme,
  series: BarSeriesView,
  layout: BarLayout,
): OptionFragment {
  if (!readBoolean(config.showValueLabel, false)) return { show: false }
  return {
    show: true,
    position: layout.horizontal ? 'right' : 'top',
    fontSize: readNumber(config.labelFontSize, 11),
    ...withColor(
      resolveColor(readTrimmedText(config.labelColor), layout.resolve) ||
        theme.textMuted,
    ),
    formatter: labelFormatter(series, layout),
  }
}

/**
 * 构建参考线标记配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param layout 布局上下文
 */
function refLinesOf(
  config: Record<string, unknown>,
  theme: ChartTheme,
  layout: BarLayout,
): OptionFragment | undefined {
  if (layout.percent) return undefined
  const refs: MarkLineRef[] = []
  for (const row of readArray(config.refLines)) {
    const item = readRecord(row)
    const value = readLooseNumber(item.value)
    if (value === null) continue
    const color = resolveColor(readTrimmedText(item.color), layout.resolve)
    const size = readLooseNumber(item.fontSize)
    refs.push({
      value,
      label: readTrimmedText(item.label),
      ...(color === '' ? {} : { color }),
      lineType: readEnum(item.lineType, LINE_TYPES, 'dashed'),
      ...(size === null ? {} : { fontSize: size }),
      axis: layout.horizontal ? 'x' : 'y',
    })
  }
  return refs.length === 0 ? undefined : markLineRef(theme, refs)
}

/**
 * 选择承载参考线的系列索引。
 * @param view 柱图数据视图
 */
export function refHostIndex(view: BarChartView): number {
  const left = view.series.findIndex(
    (series) => isDrawable(series) && series.item.axis === 'left',
  )
  return left >= 0 ? left : view.series.findIndex(isDrawable)
}

/** 单系列构建上下文。 */
interface SeriesContext {
  /** 柱图数据视图。 */
  view: BarChartView
  /** 布局上下文。 */
  layout: BarLayout
  /** 可选的参考线配置。 */
  markLine?: OptionFragment
}

/**
 * 构建柱体几何与填充外观配置。
 * @param config 模块配置
 * @param color 主色值
 * @param layout 布局上下文
 */
function columnAppearance(
  config: Record<string, unknown>,
  color: string,
  layout: BarLayout,
): OptionFragment {
  const width = readLooseNumber(config.barWidth)
  const radius = clamp(
    readNumber(config.barRadius, BAR_RADIUS_DEFAULT),
    BAR_RADIUS_MIN,
    BAR_RADIUS_MAX,
  )
  return {
    ...(layout.peak
      ? { type: 'pictorialBar', symbol: PEAK_SYMBOL, clip: true }
      : { type: 'bar' }),
    ...(width === null
      ? {}
      : { barMaxWidth: clamp(width, BAR_WIDTH_MIN, BAR_WIDTH_MAX) }),
    itemStyle: {
      color: barFill(color, config, layout),
      ...(layout.peak ? {} : { borderRadius: radius }),
      opacity: clamp(readNumber(config.barOpacity, 1), 0, 1),
    },
  }
}

/**
 * 构建单个图表系列配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param series 数据组视图
 * @param ctx 系列构建上下文
 */
function oneSeries(
  config: Record<string, unknown>,
  theme: ChartTheme,
  series: BarSeriesView,
  ctx: SeriesContext,
): OptionFragment {
  const line = series.item.plot === 'line'
  const color = ctx.layout.colorOf(series)
  const stack = stackOf(series, ctx.view, ctx.layout)
  const showLabel = readBoolean(config.showValueLabel, false)
  const axisIndex = series.item.axis === 'right' && ctx.layout.hasRight ? 1 : 0
  return {
    name: series.legendName,
    data: seriesData(series, ctx.layout, showLabel),
    ...(stack === '' ? {} : { stack }),
    ...(ctx.layout.horizontal
      ? { xAxisIndex: axisIndex }
      : { yAxisIndex: axisIndex }),
    ...(line
      ? {
          type: 'line',
          smooth: true,
          symbolSize: 5,
          lineStyle: { ...withColor(color) },
          itemStyle: { ...withColor(color) },
        }
      : columnAppearance(config, color, ctx.layout)),
    label: seriesLabel(config, theme, series, ctx.layout),
    ...(ctx.markLine === undefined ? {} : { markLine: ctx.markLine }),
  }
}

/**
 * 构建图例项名称与配色列表。
 * @param view 柱图数据视图
 * @param theme 当前主题
 * @param layout 布局上下文
 */
function legendData(
  view: BarChartView,
  theme: ChartTheme,
  layout: BarLayout,
): OptionFragment[] {
  return view.series.map((series) => ({
    name: series.legendName,
    textStyle: {
      ...withColor(series.state === 'error' ? theme.textMuted : theme.text),
    },
    itemStyle: {
      ...withColor(
        isDrawable(series) ? layout.colorOf(series) : theme.textMuted,
      ),
    },
  }))
}

/**
 * 生成提示框中单个数据组的 HTML 文本。
 * @param series 数据组视图
 * @param cell 类目索引
 * @param layout 布局上下文
 */
function tooltipLine(
  series: BarSeriesView,
  cell: number,
  layout: BarLayout,
): string {
  const text = cellText(series.data[cell] ?? null, series.item, layout.format)
  const share = drawsShare(series, layout)
    ? shareText(series.shares[cell] ?? null)
    : ''
  const tail = share === '' ? '' : `${JOIN}${escapeHtml(share)}`
  return `${escapeHtml(series.legendName)} ${escapeHtml(text || NO_DATA)}${tail}`
}

/**
 * 创建提示框 HTML 格式化函数。
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function tooltipFormatter(
  view: BarChartView,
  layout: BarLayout,
): (params: unknown) => string {
  return (params: unknown) => {
    const lines: string[] = []
    let head = ''
    for (const row of Array.isArray(params) ? params : [params]) {
      const entry = readRecord(row)
      const at = readNumber(entry.seriesIndex, -1)
      const cell = readNumber(entry.dataIndex, -1)
      const series = view.series[at]
      if (series === undefined) continue
      head = escapeHtml(readText(entry.axisValueLabel))
      if (view.source === 'live' && at !== cell) continue
      lines.push(tooltipLine(series, cell, layout))
    }
    if (lines.length === 0) return ''
    return head === '' ? lines.join('<br/>') : [head, ...lines].join('<br/>')
  }
}

/**
 * 提取点击图元对应的联动值。
 * @param view 柱图数据视图
 * @param params 图元点击回调参数
 */
export function pickedBarValue(view: BarChartView, params: unknown): string {
  const at = readNumber(readRecord(params).seriesIndex, -1)
  return view.series[at]?.emitValue ?? ''
}

/**
 * 计算正负对称模式下的值轴绝对值上限。
 * @param view 柱图数据视图
 */
export function symmetricBound(view: BarChartView): number | undefined {
  let top = 0
  for (const series of view.series) {
    for (const value of series.data) {
      if (value !== null) top = Math.max(top, Math.abs(value))
    }
  }
  return top > 0 ? top : undefined
}

/**
 * 读取类目轴标签显示间隔。
 * @param config 模块配置
 */
function labelInterval(config: Record<string, unknown>): number | 'auto' {
  const raw = readLooseNumber(config.xLabelInterval)
  return raw === null || raw < 0 ? 'auto' : Math.trunc(raw)
}

/**
 * 创建数值轴刻度格式化函数。
 * @param share 是否格式化为百分比
 * @param layout 布局上下文
 */
function axisTextOf(
  share: boolean,
  layout: BarLayout,
): (value: number) => string {
  return (value: number) =>
    share ? shareText(value) : cellText(value, AXIS_ITEM, layout.format)
}

/**
 * 判断右轴是否展示百分比占比。
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function rightDrawsShare(view: BarChartView, layout: BarLayout): boolean {
  return view.series.some(
    (series) => series.item.axis === 'right' && drawsShare(series, layout),
  )
}

/**
 * 计算需纳入对应数值轴范围的参考线极值。
 * @param config 模块配置
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function refExtentOf(
  config: Record<string, unknown>,
  view: BarChartView,
  layout: BarLayout,
): { axis: number; dataMin: number; dataMax: number } | null {
  if (layout.percent || layout.diverging) return null
  const host = view.series[refHostIndex(view)]
  const marks = readArray(config.refLines).flatMap((row) => {
    const value = readLooseNumber(readRecord(row).value)
    return value === null ? [] : [value]
  })
  if (host === undefined || marks.length === 0) return null
  return {
    axis: host.item.axis === 'right' && layout.hasRight ? 1 : 0,
    dataMin: Math.min(...marks),
    dataMax: Math.max(...marks),
  }
}

/**
 * 构建主副数值轴配置列表。
 * @param config 模块配置
 * @param theme 当前主题
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function valueAxes(
  config: Record<string, unknown>,
  theme: ChartTheme,
  view: BarChartView,
  layout: BarLayout,
): OptionFragment[] {
  const bound = layout.diverging ? symmetricBound(view) : undefined
  const scale = readBoolean(config.yScale, false)
  const common = {
    labelFontSize: readNumber(config.axisLabelFontSize, 11),
    nameFontSize: readNumber(config.axisNameFontSize, 11),
    ...(bound === undefined ? {} : { min: -bound, max: bound }),
  }
  /**
   * 判断指定数值轴上是否存在峰形柱系列。
   * @param axis 目标数值轴
   */
  const hasPeak = (axis: BarAxis) =>
    layout.peak &&
    view.series.some(({ item }) => item.plot === 'bar' && item.axis === axis)
  /**
   * 生成单条数值轴的刻度与范围片段。
   * @param share 是否为百分比轴
   * @param axis 目标数值轴
   */
  const ofShare = (share: boolean, axis: BarAxis) => ({
    ...common,
    scale: scale && !hasPeak(axis),
    axisLabelFormatter: axisTextOf(share, layout),
    ...(share ? { min: 0, max: PERCENT_MAX } : {}),
  })
  const refs = refExtentOf(config, view, layout)
  /**
   * 返回指定轴索引的参考线范围覆盖项。
   * @param axis 轴索引
   */
  const extentOf = (axis: number) =>
    refs?.axis === axis ? { dataMin: refs.dataMin, dataMax: refs.dataMax } : {}
  const name = readTrimmedText(
    layout.horizontal ? config.xAxisName : config.yAxisName,
  )
  const axes = [
    valueAxis(theme, {
      ...ofShare(layout.percent, 'left'),
      ...extentOf(0),
      name,
    }),
  ]
  if (layout.hasRight) {
    axes.push(
      valueAxis(theme, {
        ...ofShare(rightDrawsShare(view, layout), 'right'),
        ...extentOf(1),
        splitLine: false,
      }),
    )
  }
  return axes
}

/**
 * 构建类目轴配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function catAxis(
  config: Record<string, unknown>,
  theme: ChartTheme,
  view: BarChartView,
  layout: BarLayout,
): OptionFragment {
  return categoryAxis(theme, view.categories, {
    name: readTrimmedText(
      layout.horizontal ? config.yAxisName : config.xAxisName,
    ),
    boundaryGap: readBoolean(config.boundaryGap, true),
    interval: labelInterval(config),
    labelFontSize: readNumber(config.axisLabelFontSize, 11),
    nameFontSize: readNumber(config.axisNameFontSize, 11),
    ...(layout.horizontal ? { inverse: true } : {}),
  })
}

/**
 * 解析当前渲染帧的布局与样式上下文。
 * @param config 模块配置
 * @param view 柱图数据视图
 * @param theme 当前主题
 * @param resolve 颜色解析函数
 */
function layoutOf(
  config: Record<string, unknown>,
  view: BarChartView,
  theme: ChartTheme,
  resolve: ColorResolver,
): BarLayout {
  const style: BarStyle = readEnum(
    config.chartStyle,
    BAR_STYLE_VALUES,
    'grouped',
  )
  const palette = resolvePalette(config, theme, resolve)
  const shape = readEnum(config.barShape, BAR_SHAPE_VALUES, 'rect')
  return {
    style,
    peak:
      shape === 'peak' &&
      style === 'grouped' &&
      view.source === 'live' &&
      view.series.some((series) => series.item.plot === 'bar'),
    horizontal: style === 'horizontal',
    percent: style === 'percent',
    diverging: style === 'diverging',
    format: readBarFormat(config),
    hasRight: view.series.some((series) => series.item.axis === 'right'),
    gradientTo: resolveColor(readTrimmedText(config.barGradientTo), resolve),
    colorOf: (series) => colorOf(series, palette, resolve),
    resolve,
  }
}

/**
 * 构建提示框配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function tooltipOf(
  config: Record<string, unknown>,
  theme: ChartTheme,
  view: BarChartView,
  layout: BarLayout,
): OptionFragment {
  if (!readBoolean(config.showTooltip, true)) return { show: false }
  return {
    trigger: 'axis',
    axisPointer: { type: 'shadow' },
    ...tooltipStyle(theme, {
      fontSize: readNumber(config.tooltipFontSize, 12),
    }),
    formatter: tooltipFormatter(view, layout),
  }
}

/**
 * 构建图例配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function legendOf(
  config: Record<string, unknown>,
  theme: ChartTheme,
  view: BarChartView,
  layout: BarLayout,
): OptionFragment {
  if (!readBoolean(config.showLegend, true)) return { show: false }
  return legendStyle(theme, {
    data: legendData(view, theme, layout),
    fontSize: readNumber(config.legendFontSize, 11),
    ...(layout.percent ? { selectedMode: false } : {}),
  })
}

/**
 * 构建全部图表系列配置列表。
 * @param config 模块配置
 * @param theme 当前主题
 * @param view 柱图数据视图
 * @param layout 布局上下文
 */
function allSeries(
  config: Record<string, unknown>,
  theme: ChartTheme,
  view: BarChartView,
  layout: BarLayout,
): OptionFragment[] {
  const host = refHostIndex(view)
  const marks = refLinesOf(config, theme, layout)
  return view.series.map((series, at) =>
    oneSeries(config, theme, series, {
      view,
      layout,
      ...(at === host && marks !== undefined ? { markLine: marks } : {}),
    }),
  )
}

const SIDE_ZOOM_RIGHT = 34 // 横向模式右侧缩放条预留宽度

/**
 * 计算启用缩放条时的绘图区额外留白。
 * @param zoom 是否启用缩放条
 * @param layout 布局上下文
 * @param bottom 竖向模式底部留白
 */
function zoomInset(
  zoom: boolean,
  layout: BarLayout,
  bottom: number,
): { right?: number; bottom?: number } {
  if (!zoom) return {}
  return layout.horizontal ? { right: SIDE_ZOOM_RIGHT } : { bottom }
}

/**
 * 构建对比柱图完整图表选项。
 * @param config 模块配置
 * @param view 柱图数据视图
 * @param theme 当前主题
 * @param resolve 颜色解析函数
 */
export function buildBarOption(
  config: Record<string, unknown>,
  view: BarChartView,
  theme: ChartTheme,
  resolve: ColorResolver,
): ECOption {
  const layout = layoutOf(config, view, theme, resolve)
  const zoom = readBoolean(config.showDataZoom, false)
  const legend = readBoolean(config.showLegend, true)
  const band = bottomBand({
    legend,
    legendFontSize: readNumber(config.legendFontSize, 11),
  })
  const values = valueAxes(config, theme, view, layout)
  const category = catAxis(config, theme, view, layout)
  return {
    ...TRANSPARENT_BG,
    ...animationOpts(config),
    grid: cartesianGrid({ legend, ...zoomInset(zoom, layout, band.grid) }),
    ...(layout.horizontal
      ? { xAxis: values, yAxis: [category] }
      : { xAxis: [category], yAxis: values }),
    tooltip: tooltipOf(config, theme, view, layout),
    legend: legendOf(config, theme, view, layout),
    ...(zoom
      ? {
          dataZoom: dataZoomSlider(
            theme,
            layout.horizontal
              ? { orient: 'vertical', yAxisIndex: 0 }
              : { orient: 'horizontal', xAxisIndex: 0, bottom: band.zoom },
          ),
        }
      : {}),
    series: allSeries(config, theme, view, layout),
  }
}
