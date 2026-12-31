/**
 * @fileoverview 对话数据分析图表卡片的 ECharts 配置构造器。
 */
import type { EChartsOption } from 'echarts'
import type { ChartArtifact, ChartYAxisSpec } from './visualTools'

/** 图表渲染所需的文字、网格与系列主题配色。 */
export interface ChatChartTheme {
  text: string
  muted: string
  grid: string
  surface: string
  seriesPalette: readonly string[]
}

/**
 * 格式化纵轴标题与单位显示文本。
 * @param axis 可选的纵轴定义
 */
function axisTitle(axis: ChartYAxisSpec | undefined): string {
  if (axis === undefined) return ''
  return axis.unit ? `${axis.name} (${axis.unit})` : axis.name
}

/**
 * 构造饼图类型的 ECharts 渲染配置。
 * @param artifact 结构化图表产物
 * @param theme 当前主题配色集合
 */
function buildPieOption(
  artifact: ChartArtifact,
  theme: ChatChartTheme,
): EChartsOption {
  const first = artifact.series[0]
  const data = artifact.categories.flatMap((name, index) => {
    const value = first?.values[index] ?? null
    return value === null || value < 0 ? [] : [{ name, value }]
  })
  return {
    backgroundColor: 'transparent',
    color: [...theme.seriesPalette],
    textStyle: { color: theme.text },
    tooltip: { trigger: 'item', renderMode: 'richText' },
    legend: {
      type: 'scroll',
      bottom: 0,
      textStyle: { color: theme.muted },
    },
    series: [
      {
        name: first?.name ?? artifact.title,
        type: 'pie',
        radius: ['36%', '66%'],
        center: ['50%', '46%'],
        label: { color: theme.text, formatter: '{b}: {d}%' },
        data,
      },
    ],
  }
}

/**
 * 构造单纵轴或双纵轴的 ECharts 坐标轴配置。
 * @param artifact 结构化图表产物
 * @param theme 当前主题配色集合
 */
function buildYAxes(
  artifact: ChartArtifact,
  theme: ChatChartTheme,
): NonNullable<EChartsOption['yAxis']> {
  const needsDual =
    (artifact.y_axes?.length ?? 0) === 2 ||
    artifact.series.some((one) => one.y_axis_index === 1)
  const lineStyle = { color: theme.grid }
  const leftAxis = artifact.y_axes?.[0]
  const baseLeft = {
    type: 'value' as const,
    name: axisTitle(leftAxis),
    nameTextStyle: { color: theme.muted },
    axisLabel: { color: theme.muted },
    axisLine: { show: true, lineStyle },
    splitLine: { lineStyle },
  }
  if (!needsDual) return baseLeft
  const rightAxis = artifact.y_axes?.[1]
  return [
    baseLeft,
    {
      type: 'value' as const,
      name: axisTitle(rightAxis),
      nameTextStyle: { color: theme.muted },
      axisLabel: { color: theme.muted },
      axisLine: { show: true, lineStyle },
      splitLine: { show: false },
    },
  ]
}

/**
 * 将结构化图表产物转换为适配当前主题的 ECharts 配置对象。
 * @param artifact 结构化图表产物
 * @param theme 当前主题配色集合
 */
export function buildChatChartOption(
  artifact: ChartArtifact,
  theme: ChatChartTheme,
): EChartsOption {
  if (artifact.chart_type === 'pie') {
    return buildPieOption(artifact, theme)
  }
  const hasLegend = artifact.series.length > 1
  const lineStyle = { color: theme.grid }
  const rotate = artifact.categories.length > 8 ? 24 : 0
  return {
    backgroundColor: 'transparent',
    animation: true,
    color: [...theme.seriesPalette],
    textStyle: { color: theme.text },
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    legend: {
      show: hasLegend,
      type: 'scroll',
      bottom: 0,
      textStyle: { color: theme.muted },
    },
    grid: {
      left: 12,
      right: 16,
      top: 32,
      bottom: hasLegend ? 36 : 16,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      data: artifact.categories,
      axisLabel: { color: theme.muted, rotate },
      axisLine: { lineStyle },
      axisTick: { show: false },
    },
    yAxis: buildYAxes(artifact, theme),
    series: artifact.series.map((item) => {
      const seriesType =
        item.type ?? (artifact.chart_type === 'bar' ? 'bar' : 'line')
      return {
        name: item.unit ? `${item.name} (${item.unit})` : item.name,
        type: seriesType,
        yAxisIndex: item.y_axis_index ?? 0,
        data: item.values,
        connectNulls: false,
        ...(seriesType === 'line'
          ? { smooth: false, symbolSize: 6, lineStyle: { width: 2 } }
          : { barMaxWidth: 32 }),
      }
    }),
  }
}
