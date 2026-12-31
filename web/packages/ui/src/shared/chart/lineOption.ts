/** @fileoverview 折线图配置组装，负责按分组配置坐标轴、保留数据断档并应用主题令牌配色。 */
import { readToken } from '@dt/tokens'

import { axisGroups, toChartData, unitOfAxis } from './series'
import type { DtChartDatum, DtChartSeries } from './series'
import { createTooltipFormatter } from './tooltip'
import type { DtTooltipParam } from './tooltip'

// 系列配色令牌列表
const SERIES_COLOR_TOKENS = [
  '--accent-primary',
  '--state-success',
  '--state-warning',
  '--state-danger',
  '--accent-secondary',
  '--state-idle',
] as const

const AXIS_OFFSET_PX = 56 // 同侧第二条 Y 轴的外移量
const LINE_WIDTH_PX = 1.5 // 折线描边宽度
// 绘图区四边留白像素
const GRID_INSET_PX = { left: 56, right: 56, top: 36, bottom: 28 }

/** 折线图使用的主题配色集合。 */
interface ChartTheme {
  palette: string[]
  axis: string | undefined
  font: string | undefined
  label: string | undefined
  split: string | undefined
  surface: string | undefined
  text: string | undefined
}

/** 折线与坐标轴线条样式。 */
interface ChartLineStyle {
  color?: string | undefined
  width?: number | undefined
}

/** 折线图坐标轴配置。 */
interface ChartAxis {
  type: 'time' | 'value'
  show?: boolean
  name?: string | undefined
  nameTextStyle?: { color?: string | undefined } | undefined
  position?: 'left' | 'right' | undefined
  offset?: number | undefined
  scale?: boolean | undefined
  axisLine: { show?: boolean | undefined; lineStyle: ChartLineStyle }
  axisLabel: { color?: string | undefined; hideOverlap?: boolean | undefined }
  splitLine: { show: boolean; lineStyle: ChartLineStyle }
}

/** 折线图单条系列配置。 */
interface ChartLineSeries {
  id: string
  name: string
  type: 'line'
  yAxisIndex: number
  showSymbol: boolean
  /** 缺失数据点保持断档，不连线跨越。 */
  connectNulls: false
  lineStyle: ChartLineStyle
  data: DtChartDatum[]
}

/** 折线图完整渲染配置。 */
export type DtChartOption = {
  color?: string[]
  textStyle?: { fontFamily: string }
  grid: { left: number; right: number; top: number; bottom: number }
  legend: {
    type: 'scroll'
    top: number
    textStyle: { color?: string | undefined }
  }
  tooltip: {
    trigger: 'axis'
    backgroundColor?: string | undefined
    borderColor?: string | undefined
    textStyle: { color?: string | undefined }
    formatter: (params: readonly DtTooltipParam[]) => HTMLElement
  }
  xAxis: ChartAxis
  yAxis: ChartAxis[]
  series: ChartLineSeries[]
}

/**
 * 读取主题令牌值，缺省时返回 undefined。
 * @param name 主题令牌名称
 */
function tokenValue(name: string): string | undefined {
  const value = readToken(name, '')
  return value === '' ? undefined : value
}

/** 汇总折线图所需的当前主题配色。 */
function chartTheme(): ChartTheme {
  return {
    palette: SERIES_COLOR_TOKENS.map(tokenValue).filter(
      (color) => color !== undefined,
    ),
    axis: tokenValue('--border-default'),
    font: tokenValue('--font-family-harmony'),
    label: tokenValue('--text-secondary'),
    split: tokenValue('--border-subtle'),
    surface: tokenValue('--surface-overlay'),
    text: tokenValue('--text-primary'),
  }
}

/**
 * 为每个坐标轴分组构建对应的 Y 轴配置。
 * @param series 全部系列
 * @param theme 主题配色集合
 */
function buildYAxes(
  series: readonly DtChartSeries[],
  theme: ChartTheme,
): ChartAxis[] {
  const groups = axisGroups(series)
  return (groups.length > 0 ? groups : ['']).map((axis, index) => ({
    type: 'value' as const,
    show: series.length > 0,
    name: unitOfAxis(series, axis),
    nameTextStyle: { color: theme.label },
    position: index % 2 === 0 ? ('left' as const) : ('right' as const),
    offset: Math.floor(index / 2) * AXIS_OFFSET_PX,
    scale: true,
    axisLine: { show: true, lineStyle: { color: theme.axis } },
    axisLabel: { color: theme.label },
    splitLine: { show: index === 0, lineStyle: { color: theme.split } },
  }))
}

/**
 * 将业务时序系列映射为折线图系列配置。
 * @param series 全部系列
 * @param groups 坐标轴分组键列表
 */
function buildSeries(
  series: readonly DtChartSeries[],
  groups: readonly string[],
): ChartLineSeries[] {
  return series.map((item) => ({
    id: item.key,
    name: item.name,
    type: 'line' as const,
    yAxisIndex: Math.max(groups.indexOf(item.axis), 0),
    showSymbol: false,
    connectNulls: false as const,
    lineStyle: { width: LINE_WIDTH_PX },
    data: toChartData(item.points),
  }))
}

/**
 * 组装折线图完整配置。
 * @param series 全部系列，顺序即图例顺序
 */
export function buildLineOption(
  series: readonly DtChartSeries[],
): DtChartOption {
  const theme = chartTheme()
  const groups = axisGroups(series)
  return {
    ...(theme.palette.length > 0 ? { color: theme.palette } : {}),
    ...(theme.font === undefined
      ? {}
      : { textStyle: { fontFamily: theme.font } }),
    grid: GRID_INSET_PX,
    legend: { type: 'scroll', top: 0, textStyle: { color: theme.label } },
    tooltip: {
      trigger: 'axis',
      backgroundColor: theme.surface,
      borderColor: theme.axis,
      textStyle: { color: theme.text },
      formatter: createTooltipFormatter(series),
    },
    xAxis: {
      show: series.length > 0,
      type: 'time',
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.label, hideOverlap: true },
      splitLine: { show: false, lineStyle: { color: theme.split } },
    },
    yAxis: buildYAxes(series, theme),
    series: buildSeries(series, groups),
  }
}
