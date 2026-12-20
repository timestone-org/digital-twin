/** @fileoverview 将类目组合图配置转换为图表渲染选项。 */
import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts'
import type { YAXisComponentOption } from 'echarts'
import type { ColorResolver } from '../../shared/chart/chartKit'
import type { ECOption } from '../../shared/chart/echarts'
import { resolveColor } from '../../shared/chart/theme'
import {
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'

/** 模块配置记录类型。 */
type Config = Record<string, unknown>

/** 默认空颜色解析函数。 */
const NOOP_RESOLVER: ColorResolver = () => '' // 默认空颜色解析函数

/**
 * 解析颜色配置，未解析出有效颜色时使用回退色。
 * @param raw 原始颜色配置值
 * @param fallback 回退颜色值
 * @param resolve 颜色变量解析函数
 */
function readColor(
  raw: unknown,
  fallback: string,
  resolve: ColorResolver,
): string {
  const value = typeof raw === 'string' ? resolveColor(raw, resolve) : ''
  return value || fallback
}
/**
 * 提取有限数值，非有限数返回未定义。
 * @param value 待校验的输入值
 */
function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
/**
 * 生成系列垂直渐变颜色配置。
 * @param top 起始颜色
 * @param bottom 结束颜色
 * @param row 系列配置记录
 */
function gradient(top: string, bottom: string, row: Config) {
  const start = Math.min(1, Math.max(0, readNumber(row.gradientStart, 0)))
  const end = Math.min(1, Math.max(start, readNumber(row.gradientEnd, 1)))

  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: start, color: top },
      { offset: end, color: bottom },
    ],
  }
}
/**
 * 按类目数量解析系列的数值序列。
 * @param raw 逗号分隔的读数文本
 * @param count 类目数量
 */
function seriesData(raw: unknown, count: number) {
  const source = readText(raw).split(',')
  return Array.from({ length: count }, (_, i) => {
    const cell = source[i]?.trim()
    const value = Number(cell)
    return cell && Number.isFinite(value) ? value : null
  })
}
/**
 * 将单条系列配置转换为图表系列选项。
 * @param row 系列配置记录
 * @param count 类目数量
 * @param resolve 颜色变量解析函数
 */
function makeSeries(
  row: Config,
  count: number,
  resolve: ColorResolver,
): LineSeriesOption | BarSeriesOption {
  const color = readColor(row.color, '#26c8ef', resolve)
  const end = readColor(row.endColor, '', resolve)
  const data = seriesData(row.values, count)
  const base = {
    name: readText(row.name),
    z: readNumber(row.layer, row.kind === 'bar' ? 2 : 3),
    data,
    yAxisIndex: row.axis === 'right' ? 1 : 0,
  }
  if (row.kind === 'bar')
    return {
      ...base,
      type: 'bar',
      barWidth: readNumber(row.width, 10),
      barGap: readNumber(row.barGapPercent, 30) + '%',
      itemStyle: {
        color: end ? gradient(color, end, row) : color,
        borderRadius: [3, 3, 0, 0],
      },
    }
  const size = readNumber(row.symbolSize, 3)
  return {
    ...base,
    type: 'line',
    smooth: readBoolean(row.smooth)
      ? Math.max(0, Math.min(1, readNumber(row.tension, 0.5)))
      : false,
    showSymbol: size > 0,
    showAllSymbol: true,
    symbol: 'circle',
    symbolSize: size,
    itemStyle: { color: readColor(row.symbolColor, color, resolve) },
    lineStyle: { color, width: readNumber(row.width, 2) },
    ...(row.kind === 'area'
      ? {
          areaStyle: {
            color: gradient(color, end || 'transparent', row),
            opacity: Math.max(
              0,
              Math.min(1, readNumber(row.fillOpacity, 0.45)),
            ),
          },
        }
      : {}),
  }
}
/**
 * 构建指定方向的数值坐标轴选项。
 * @param config 模块配置记录
 * @param side 坐标轴所在侧
 * @param gridSide 显示网格线的坐标轴侧
 * @param resolve 颜色变量解析函数
 */
function axis(
  config: Config,
  side: 'left' | 'right',
  gridSide: 'left' | 'right',
  resolve: ColorResolver,
): YAXisComponentOption {
  const upper = numeric(side === 'left' ? config.leftMax : config.rightMax)
  const interval = numeric(side === 'left' ? config.leftStep : config.rightStep)
  const gridColor = readColor(config.gridColor, '#384462', resolve)
  const axisLineColor = readColor(config.axisLineColor, gridColor, resolve)
  const labelColor = readColor(config.labelColor, '#e1e3f0', resolve)
  return {
    type: 'value',
    position: side,
    ...(upper === undefined ? {} : { max: upper }),
    ...(interval && interval > 0 ? { interval } : {}),
    axisLine: {
      show: readBoolean(config.showAxisLine),
      lineStyle: {
        color: axisLineColor,
      },
    },
    axisTick: { show: false },
    axisLabel: {
      color: labelColor,
      fontWeight: readBoolean(config.axisBold) ? 'bold' : 'normal',
      fontSize: readNumber(config.fontSize, 12),
      formatter:
        '{value}' +
        readText(side === 'left' ? config.leftUnit : config.rightUnit),
    },
    splitLine: {
      show: side === gridSide,
      lineStyle: {
        color: gridColor,
        width: readNumber(config.gridWidth, 1),
        type: readBoolean(config.gridDashed)
          ? [
              readNumber(config.gridDashLength, 4),
              readNumber(config.gridDashLength, 4),
            ]
          : 'solid',
      },
    },
  }
}
/**
 * 根据模块配置生成类目组合图的完整图表选项。
 * @param config 模块配置记录
 * @param resolve 颜色变量解析函数
 */
export function categoryOption(
  config: Config,
  resolve: ColorResolver = NOOP_RESOLVER,
): ECOption {
  const categories = readText(config.categories, '一月\n二月\n三月')
    .split('\n')
    .map((x) => x.replaceAll('|', '\n'))
  const rows = readArray(config.series).slice(0, 24).map(readRecord)
  const hasRight = rows.some((row) => row.axis === 'right')
  const side = hasRight && config.gridAxis === 'right' ? 'right' : 'left'
  const gridColor = readColor(config.gridColor, '#384462', resolve)
  const axisLineColor = readColor(config.axisLineColor, gridColor, resolve)
  const labelColor = readColor(config.labelColor, '#e1e3f0', resolve)
  const axes = [axis(config, 'left', side, resolve)]
  if (hasRight) axes.push(axis(config, 'right', side, resolve))
  return {
    animation: false,
    grid: {
      left: readNumber(config.insetLeft, 45),
      right: readNumber(config.insetRight, 32),
      top: readNumber(config.insetTop, 18),
      bottom: readNumber(config.insetBottom, 38),
      outerBoundsMode: 'none',
    },
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    xAxis: {
      type: 'category',
      data: categories,
      boundaryGap: readBoolean(config.boundaryGap, true),
      axisTick: { show: false },
      axisLine: {
        lineStyle: {
          color: axisLineColor,
        },
      },
      axisLabel: {
        color: labelColor,
        interval: readNumber(config.categoryInterval, 0),
        fontWeight: readBoolean(config.axisBold) ? 'bold' : 'normal',
        fontSize: readNumber(config.fontSize, 12),
        margin: 7,
      },
    },
    yAxis: axes,
    series: rows.map((row) => makeSeries(row, categories.length, resolve)),
  }
}
