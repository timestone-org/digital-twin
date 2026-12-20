/**
 * @fileoverview 日历热力图渲染配置构建器，将指标视图转换为图表选项。
 */
import {
  animationOpts,
  cartesianGrid,
  categoryAxis,
  escapeHtml,
  tooltipStyle,
  visualMapContinuous,
  TRANSPARENT_BG,
  type OptionFragment,
} from '../../shared/chart/chartKit'
import type { ECOption } from '../../shared/chart/echarts'
import { withColor, type ChartTheme } from '../../shared/chart/theme'
import {
  readArray,
  readBoolean,
  readEnum,
  readLooseNumber,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'
import { fmtTrim } from '../../shared/format'
import {
  cellText,
  monthOf,
  monthsOf,
  spanOf,
  valueRangeOf,
  type DaySpan,
  type MetricView,
  type ValueRange,
} from './days'
import {
  CALENDAR_STYLE_VALUES,
  CELL_GAP_DEFAULT,
  CELL_GAP_MAX,
  CELL_GAP_MIN,
  COLOR_SCALE_VALUES,
  type CalendarStyle,
} from './options'

const CHART_LEFT = 44 // 绘图区左侧留白（px）
const CHART_RIGHT = 12 // 绘图区右侧留白（px）

const TITLE_ROOM = 9 // 单块标题预留高度（%）

const BLOCK_GAP = 3 // 相邻块间距（%）

const SCALE_ROOM = 16 // 有色标时底部预留高度（%）
const BARE_ROOM = 4 // 无色标时底部预留高度（%）

const MIN_BLOCK = 8 // 单块最小高度（%）

const TITLE_FONT_SIZE = 12 // 标题字号
const LABEL_FONT_SIZE = 11 // 坐标标签字号

// 星期标签列表（周日起）
const DAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'] as const

// 月份标签列表（一月起）
const MONTH_NAMES = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
] as const

const DAYS_IN_MONTH = 31 // 单月最大天数
// 矩阵横轴日期编号列表
const DAY_NUMBERS = Array.from({ length: DAYS_IN_MONTH }, (_, index) =>
  String(index + 1),
)

const PCT_DIGITS = 2 // 百分比保留小数位

const MONTH_KEY_LENGTH = 7 // 年月键字符串长度

/**
 * 格式化数值为百分比字符串。
 * @param value 百分比数值
 */
function pct(value: number): string {
  return `${fmtTrim(value, PCT_DIGITS)}%`
}

/**
 * 将数字补足为两位字符串。
 * @param value 待格式化数值
 */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 仅在颜色非空时返回边框色配置对象。
 * @param color 已解析颜色值
 */
function withBorderColor(color: string): { borderColor?: string } {
  return color ? { borderColor: color } : {}
}

/** 单个日历块的纵向布局位置。 */
interface BlockBox {
  /** 标题顶部位置。 */
  titleTop: string
  /** 坐标区顶部位置。 */
  top: string
  /** 坐标区高度。 */
  height: string
}

/**
 * 计算多个日历块的纵向均分位置。
 * @param count 指标块数量
 * @param hasScale 是否显示底部色标
 */
export function blocksOf(count: number, hasScale: boolean): BlockBox[] {
  const room = hasScale ? SCALE_ROOM : BARE_ROOM
  const share = (100 - room) / Math.max(count, 1)
  return Array.from({ length: count }, (_, index) => {
    const base = index * share
    return {
      titleTop: pct(base + 1),
      top: pct(base + TITLE_ROOM),
      height: pct(Math.max(share - TITLE_ROOM - BLOCK_GAP, MIN_BLOCK)),
    }
  })
}

/**
 * 解析色阶上下限区间，留空端按数据自动计算。
 * @param config 模块配置
 * @param views 全部指标视图
 */
export function scaleOf(
  config: Record<string, unknown>,
  views: readonly MetricView[],
): ValueRange | null {
  const low = readLooseNumber(config.minValue)
  const high = readLooseNumber(config.maxValue)
  if (low !== null && high !== null) {
    return { min: Math.min(low, high), max: Math.max(low, high) }
  }
  const range = valueRangeOf(views)
  if (range === null) return null
  const min = low ?? range.min
  const max = high ?? range.max
  return { min: Math.min(min, max), max: Math.max(min, max) }
}

/**
 * 生成单个指标块的标题文本。
 * @param view 指标视图
 */
export function titleTextOf(view: MetricView): string {
  const base = view.unit === '' ? view.name : `${view.name} · ${view.unit}`
  return view.note === '' ? base : `${base}（${view.note}）`
}

/**
 * 构建各指标块的标题配置列表。
 * @param views 全部指标视图
 * @param boxes 各块纵向布局位置
 * @param theme 当前主题
 */
function titlesOf(
  views: readonly MetricView[],
  boxes: readonly BlockBox[],
  theme: ChartTheme,
): OptionFragment[] {
  return views.map((view, index) => ({
    text: titleTextOf(view),
    left: 0,
    top: boxes[index]?.titleTop,
    textStyle: {
      fontSize: TITLE_FONT_SIZE,
      ...withColor(view.note === '' ? theme.text : theme.textMuted),
    },
  }))
}

/**
 * 构建单个日历坐标系配置。
 * @param box 纵向布局位置
 * @param span 日期跨度
 * @param theme 当前主题
 */
function calendarOf(
  box: BlockBox | undefined,
  span: DaySpan,
  theme: ChartTheme,
): OptionFragment {
  return {
    left: CHART_LEFT,
    right: CHART_RIGHT,
    top: box?.top,
    height: box?.height,
    cellSize: 'auto',
    range: [span.from, span.to],
    splitLine: { lineStyle: { ...withColor(theme.axisLine) } },
    itemStyle: { borderWidth: 0, ...withColor(theme.splitLine) },
    dayLabel: {
      fontSize: LABEL_FONT_SIZE,
      nameMap: [...DAY_NAMES],
      ...withColor(theme.textMuted),
    },
    monthLabel: {
      fontSize: LABEL_FONT_SIZE,
      nameMap: [...MONTH_NAMES],
      ...withColor(theme.textMuted),
    },
    yearLabel: { show: false },
  }
}

/**
 * 构建单个矩阵网格布局配置。
 * @param box 纵向布局位置
 */
function gridOf(box: BlockBox | undefined): OptionFragment {
  return {
    ...cartesianGrid({
      left: CHART_LEFT,
      right: CHART_RIGHT,
      ...(box ? { top: box.top } : {}),
      labelsInside: false,
    }),
    height: box?.height,
  }
}

/**
 * 构建热力单元格间距与边框样式。
 * @param config 模块配置
 * @param theme 当前主题
 */
function cellStyle(
  config: Record<string, unknown>,
  theme: ChartTheme,
): OptionFragment {
  const gap = Math.min(
    CELL_GAP_MAX,
    Math.max(CELL_GAP_MIN, readNumber(config.cellGap, CELL_GAP_DEFAULT)),
  )
  return { borderWidth: gap, ...withBorderColor(theme.splitLine) }
}

/**
 * 转换指标日格为日历坐标系数据项。
 * @param view 指标视图
 */
function calendarData(view: MetricView): unknown[][] {
  return view.cells.map((cell) => [cell.day, cell.value])
}

/**
 * 转换指标日格为月日矩阵坐标系数据项。
 * @param view 指标视图
 * @param months 纵轴年月列表
 */
function matrixData(view: MetricView, months: readonly string[]): unknown[][] {
  const found: unknown[][] = []
  for (const cell of view.cells) {
    const row = months.indexOf(monthOf(cell.day))
    const column = Number(cell.day.slice(MONTH_KEY_LENGTH + 1)) - 1
    if (row >= 0 && column >= 0) found.push([column, row, cell.value])
  }
  return found
}

/**
 * 创建提示框 HTML 格式化函数。
 * @param views 全部指标视图
 * @param months 矩阵纵轴年月列表
 * @param style 图表布局样式
 */
function tooltipFormatter(
  views: readonly MetricView[],
  months: readonly string[],
  style: CalendarStyle,
): (params: unknown) => string {
  return (params: unknown) => {
    const record = readRecord(params)
    const view = views[readNumber(record.seriesIndex, -1)]
    if (view === undefined) return ''
    const cell = readArray(record.value)
    const onCalendar = style === 'calendar'
    const day = onCalendar
      ? readText(cell[0])
      : `${months[readNumber(cell[1], -1)] ?? ''}-${pad2(readNumber(cell[0], -1) + 1)}`
    const value = cell[onCalendar ? 1 : 2]
    return `${escapeHtml(day)}<br/>${escapeHtml(view.name)} ${escapeHtml(cellText(value, view))}`
  }
}

/**
 * 提取点击日历格对应的联动值。
 * @param views 全部指标视图
 * @param params 图元点击回调参数
 */
export function pickedMetricValue(
  views: readonly MetricView[],
  params: unknown,
): string {
  return views[readNumber(readRecord(params).seriesIndex, -1)]?.emitValue ?? ''
}

/** 日历与矩阵布局共用的渲染构建输入。 */
interface PaintInput {
  /** 模块配置。 */
  config: Record<string, unknown>
  /** 全部指标视图。 */
  views: readonly MetricView[]
  /** 当前主题。 */
  theme: ChartTheme
  /** 各块纵向布局位置。 */
  boxes: readonly BlockBox[]
  /** 共用日期跨度。 */
  span: DaySpan
  /** 矩阵纵轴年月列表。 */
  months: readonly string[]
}

/**
 * 构建日历布局所需的坐标系与系列配置。
 * @param input 渲染构建输入
 */
function calendarLayers(input: PaintInput): OptionFragment {
  const style = cellStyle(input.config, input.theme)
  return {
    calendar: input.views.map((_, index) =>
      calendarOf(input.boxes[index], input.span, input.theme),
    ),
    series: input.views.map((view, index) => ({
      type: 'heatmap',
      coordinateSystem: 'calendar',
      calendarIndex: index,
      name: view.name,
      data: calendarData(view),
      itemStyle: style,
    })),
  }
}

/**
 * 构建月日矩阵布局所需的坐标系与系列配置。
 * @param input 渲染构建输入
 */
function matrixLayers(input: PaintInput): OptionFragment {
  const style = cellStyle(input.config, input.theme)
  const axisText = {
    labelFontSize: LABEL_FONT_SIZE,
    boundaryGap: true,
  }
  return {
    grid: input.views.map((_, index) => gridOf(input.boxes[index])),
    xAxis: input.views.map((_, index) => ({
      ...categoryAxis(input.theme, [...DAY_NUMBERS], axisText),
      gridIndex: index,
    })),
    yAxis: input.views.map((_, index) => ({
      ...categoryAxis(input.theme, [...input.months], axisText),
      gridIndex: index,
    })),
    series: input.views.map((view, index) => ({
      type: 'heatmap',
      xAxisIndex: index,
      yAxisIndex: index,
      name: view.name,
      data: matrixData(view, input.months),
      itemStyle: style,
    })),
  }
}

/**
 * 构建提示框配置。
 * @param config 模块配置
 * @param theme 当前主题
 * @param views 全部指标视图
 * @param months 矩阵纵轴年月列表
 * @param style 图表布局样式
 */
function tooltipOf(
  config: Record<string, unknown>,
  theme: ChartTheme,
  views: readonly MetricView[],
  months: readonly string[],
  style: CalendarStyle,
): OptionFragment {
  if (!readBoolean(config.showTooltip, true)) return { show: false }
  return {
    trigger: 'item',
    ...tooltipStyle(theme),
    formatter: tooltipFormatter(views, months, style),
  }
}

/**
 * 构建日历热力图完整图表选项。
 * @param config 模块配置
 * @param views 全部指标视图
 * @param theme 当前主题
 */
export function buildCalendarOption(
  config: Record<string, unknown>,
  views: readonly MetricView[],
  theme: ChartTheme,
): ECOption {
  const style: CalendarStyle = readEnum(
    config.chartStyle,
    CALENDAR_STYLE_VALUES,
    'calendar',
  )
  const span = spanOf(views)
  const months = span === null ? [] : monthsOf(span)
  const scale = scaleOf(config, views)
  const base: ECOption = {
    ...TRANSPARENT_BG,
    ...animationOpts(config),
    tooltip: tooltipOf(config, theme, views, months, style),
  }
  if (span === null || scale === null) return base
  const boxes = blocksOf(views.length, true)
  const input: PaintInput = { config, views, theme, boxes, span, months }
  return {
    ...base,
    title: titlesOf(views, boxes, theme),
    ...(style === 'calendar' ? calendarLayers(input) : matrixLayers(input)),
    visualMap: visualMapContinuous(theme, {
      min: scale.min,
      max: scale.max,
      diverging:
        readEnum(config.colorScale, COLOR_SCALE_VALUES, 'sequential') ===
        'diverging',
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
    }),
  }
}
