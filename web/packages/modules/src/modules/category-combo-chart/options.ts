/** @fileoverview 将声明式类目与系列转换成图表选项，保留缺测和独立坐标轴。 */
import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts'
import type { YAXisComponentOption } from 'echarts'
import type { ECOption } from '../../shared/chart/echarts'
import {
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'

type Config = Record<string, unknown>
function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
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
function seriesData(raw: unknown, count: number) {
  const source = readText(raw).split(',')
  return Array.from({ length: count }, (_, i) => {
    const cell = source[i]?.trim()
    const value = Number(cell)
    return cell && Number.isFinite(value) ? value : null
  })
}
function makeSeries(
  row: Config,
  count: number,
): LineSeriesOption | BarSeriesOption {
  const color = readText(row.color, '#26c8ef')
  const end = readText(row.endColor)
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
    itemStyle: { color: readText(row.symbolColor) || color },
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
function axis(
  config: Config,
  side: 'left' | 'right',
  gridSide: 'left' | 'right',
): YAXisComponentOption {
  const upper = numeric(side === 'left' ? config.leftMax : config.rightMax)
  const interval = numeric(side === 'left' ? config.leftStep : config.rightStep)
  return {
    type: 'value',
    position: side,
    ...(upper === undefined ? {} : { max: upper }),
    ...(interval && interval > 0 ? { interval } : {}),
    axisLine: {
      show: readBoolean(config.showAxisLine),
      lineStyle: {
        color:
          readText(config.axisLineColor) ||
          readText(config.gridColor, '#384462'),
      },
    },
    axisTick: { show: false },
    axisLabel: {
      color: readText(config.labelColor, '#e1e3f0'),
      fontWeight: readBoolean(config.axisBold) ? 'bold' : 'normal',
      fontSize: readNumber(config.fontSize, 12),
      formatter:
        '{value}' +
        readText(side === 'left' ? config.leftUnit : config.rightUnit),
    },
    splitLine: {
      show: side === gridSide,
      lineStyle: {
        color: readText(config.gridColor, '#384462'),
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
export function categoryOption(config: Config): ECOption {
  const categories = readText(config.categories, '一月\n二月\n三月')
    .split('\n')
    .map((x) => x.replaceAll('|', '\n'))
  const rows = readArray(config.series).slice(0, 24).map(readRecord)
  const hasRight = rows.some((row) => row.axis === 'right')
  const side = hasRight && config.gridAxis === 'right' ? 'right' : 'left'
  const axes = [axis(config, 'left', side)]
  if (hasRight) axes.push(axis(config, 'right', side))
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
          color:
            readText(config.axisLineColor) ||
            readText(config.gridColor, '#384462'),
        },
      },
      axisLabel: {
        color: readText(config.labelColor, '#e1e3f0'),
        interval: readNumber(config.categoryInterval, 0),
        fontWeight: readBoolean(config.axisBold) ? 'bold' : 'normal',
        fontSize: readNumber(config.fontSize, 12),
        margin: 7,
      },
    },
    yAxis: axes,
    series: rows.map((row) => makeSeries(row, categories.length)),
  }
}
