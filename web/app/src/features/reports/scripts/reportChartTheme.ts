/** @fileoverview 提供报告图表的印刷配色与图表配置，与 Word 原生图表保持一致口径。 */
import type { EChartsOption } from 'echarts'
import type { ReportSchemas } from '@dt/contracts'

/** 报告节点数值类型别名。 */
type NodeValue = ReportSchemas['NodeValue']

// 报告图表系列默认配色
export const REPORT_SERIES_COLORS = [
  '#35618D',
  '#25847D',
  '#B77936',
  '#805EA0',
  '#B5485A',
  '#4F8FBF',
  '#7A8B3D',
  '#8C6D5A',
] as const
export const REPORT_CHART_HEIGHT_CM = 7.78 // 报告图表默认高度（厘米）
const LEGEND_MARK = 'rect' // 图例标记形状
export const REPORT_PRINT_COLORS = { text: '#595959', grid: '#D9D9D9' } // 纸面印刷模式文字与网格色
// 报告表格边框、表头与隔行底色
export const REPORT_TABLE_COLORS = {
  border: '#D9D9D9',
  head: '#E8EEF4',
  zebra: '#F7F9FB',
}

/** 图表文字与网格颜色配置。 */
export interface ChartColors {
  text: string
  grid: string
}

/** 对齐后的图表类目与序列数据。 */
export interface ChartFrame {
  categories: string[]
  series: { name: string; values: (number | null)[] }[]
}

/**
 * 判断图表是否需要显示图例。
 * @param node 图表节点数据
 */
export function hasLegend(node: NodeValue): boolean {
  return node.kind === 'pie' || (node.series?.length ?? 0) > 1
}

/**
 * 将文本数值转换为有效数字，无效或空值返回 null。
 * @param value 原始数值文本
 */
function numberOf(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/**
 * 提取对齐后的图表类目与序列数值。
 * @param node 图表节点数据
 */
export function chartFrame(node: NodeValue): ChartFrame {
  const series = node.series ?? []
  if (node.categories?.length) {
    return {
      categories: node.categories,
      series: series.map((item) => ({
        name: item.name,
        values: (item.values ?? []).map(numberOf),
      })),
    }
  }
  const stamps = [
    ...new Set(series.flatMap((item) => item.points.map((point) => point.ts))),
  ].sort()
  return {
    categories: stamps,
    series: series.map((item) => {
      const byStamp = new Map(
        item.points.map((point) => [point.ts, numberOf(point.value)]),
      )
      return {
        name: item.name,
        values: stamps.map((stamp) => byStamp.get(stamp) ?? null),
      }
    }),
  }
}

/**
 * 判断图表是否包含可绘制的数据点。
 * @param node 图表节点数据
 */
export function hasChartData(node: NodeValue): boolean {
  return chartFrame(node).series.some((item) =>
    item.values.some((value) => value !== null),
  )
}

/**
 * 构建饼图配置。
 * @param frame 对齐后的图表数据
 * @param colors 文字与网格颜色
 * @param hasTitle 是否包含图内标题
 */
function pieOption(
  frame: ChartFrame,
  colors: ChartColors,
  hasTitle: boolean,
): EChartsOption {
  const first = frame.series[0]
  return {
    series: [
      {
        type: 'pie',
        name: first?.name ?? '',
        radius: hasTitle ? '58%' : '65%',
        center: ['50%', hasTitle ? '50%' : '45%'],
        percentPrecision: 0,
        label: { formatter: '{d}%', color: colors.text },
        data: frame.categories.flatMap((name, index) => {
          const value = first?.values[index] ?? null
          return value === null || value <= 0 ? [] : [{ name, value }]
        }),
      },
    ],
  }
}

/**
 * 计算横轴标签的展示间隔步长。
 * @param count 类目数量
 */
export function labelStep(count: number): number {
  return Math.max(1, Math.ceil(count / 6))
}

/**
 * 判断类目中是否存在较长标签。
 * @param categories 类目文本列表
 */
function hasLongCategories(categories: readonly string[]): boolean {
  return categories.some((item) => item.length > 8)
}

/**
 * 构建折线图或柱状图的坐标轴与系列配置。
 * @param node 图表节点数据
 * @param frame 对齐后的图表数据
 * @param colors 文字与网格颜色
 * @param topMargin 图表顶部留白
 */
function axisOption(
  node: NodeValue,
  frame: ChartFrame,
  colors: ChartColors,
  topMargin: number,
): EChartsOption {
  const line = { lineStyle: { color: colors.grid } }
  const longLabels = hasLongCategories(frame.categories)
  return {
    grid: { left: 8, right: 16, top: topMargin, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: frame.categories,
      axisLabel: {
        color: colors.text,
        interval: labelStep(frame.categories.length) - 1,
        ...(longLabels
          ? {
              width: 84,
              overflow: 'truncate',
              rotate: frame.categories.length > 4 ? 22 : 0,
            }
          : {}),
      },
      axisLine: line,
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: colors.text },
      axisLine: { show: true, ...line },
      splitLine: line,
    },
    series: frame.series.map((item) => ({
      name: item.name,
      type: node.kind === 'bar' ? 'bar' : 'line',
      data: item.values,
      connectNulls: false,
      showSymbol: false,
      barCategoryGap: '60%',
      lineStyle: { width: 2 },
    })),
  }
}

/**
 * 构建正文与核对区共用的报告图表配置。
 * @param node 图表节点数据
 * @param colors 文字与网格颜色
 * @param showTitle 是否在图内显示标题
 */
export function reportChartOption(
  node: NodeValue,
  colors: ChartColors,
  showTitle = false,
): EChartsOption {
  const frame = chartFrame(node)
  const legend = hasLegend(node)
  const titleText = showTitle ? (node.title ?? '').trim() : ''
  const hasTitle = titleText.length > 0
  const topMargin = hasTitle ? 34 : 16
  const body =
    node.kind === 'pie'
      ? pieOption(frame, colors, hasTitle)
      : axisOption(node, frame, colors, topMargin)
  return {
    backgroundColor: 'transparent',
    animation: false,
    color: [...REPORT_SERIES_COLORS],
    textStyle: { color: colors.text },
    ...(hasTitle
      ? {
          title: {
            text: titleText,
            left: 'center',
            top: 4,
            textStyle: {
              color: colors.text,
              fontSize: 12,
              fontWeight: 600,
            },
          },
        }
      : {}),
    tooltip: {
      trigger: node.kind === 'pie' ? 'item' : 'axis',
      renderMode: 'richText',
    },
    legend: {
      show: legend,
      type: 'scroll',
      icon: LEGEND_MARK,
      itemWidth: node.kind === 'line' ? 18 : 8,
      itemHeight: node.kind === 'line' ? 2 : 8,
      bottom: 0,
      textStyle: { color: colors.text },
    },
    ...body,
    ...(legend && node.kind !== 'pie'
      ? {
          grid: {
            left: 8,
            right: 16,
            top: topMargin,
            bottom: 32,
            containLabel: true,
          },
        }
      : {}),
  }
}
