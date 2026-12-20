/**
 * @fileoverview 验证对比柱图逐行状态图例在真实图表渲染中的可见性契约。
 */
import { BarChart, LineChart } from 'echarts/charts'
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  BAR_ITEMS_KEY,
  BAR_NOTES,
  BAR_VALUE_FIELD,
  barFieldKey,
  buildBarViews,
  type BarChartView,
} from '../../../src/modules/bar-chart/bars'
import { buildBarOption } from '../../../src/modules/bar-chart/option'
import type { ChartTheme } from '../../../src/shared/chart/theme'

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  SVGRenderer,
])

// 渲染测试主题色表
const THEME: ChartTheme = {
  palette: ['#3366cc', '#33aa77', '#ddaa33'],
  text: '#222222',
  textMuted: '#888888',
  axisLine: '#cccccc',
  splitLine: '#eeeeee',
  accent: '#3366cc',
  idle: '#999999',
  tooltipBg: '#ffffff',
  tooltipBorder: '#dddddd',
}

const SIZE = { width: 640, height: 400 } // 渲染画布尺寸

// 示例三组数据配置
const THREE = [
  { name: '1# 线', unit: 't' },
  { name: '2# 线', unit: 't' },
  { name: '3# 线', unit: 't' },
]

// 启用图例的柱图测试配置
const CONFIG = { [BAR_ITEMS_KEY]: THREE, showLegend: true, precision: 0 }

/**
 * 构造指定状态列表对应的实时柱图视图模型。
 * @param states 各行槽位状态列表
 */
function viewOf(states: readonly ('ok' | 'pending' | 'error')[]): BarChartView {
  const slots: Record<string, { state: 'ok' | 'pending' | 'error' }> = {}
  states.forEach((state, index) => {
    slots[barFieldKey(index, BAR_VALUE_FIELD)] = { state }
  })
  return buildBarViews({
    config: CONFIG,
    rows: states.map((_, index) => ({ [BAR_VALUE_FIELD]: 30 + index })),
    slots,
  })
}

/**
 * 将图表配置渲染为 SVG 字符串。
 * @param option 图表配置对象
 */
function renderSvg(
  option: Parameters<echarts.ECharts['setOption']>[0],
): string {
  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    ...SIZE,
  })
  chart.setOption(option)
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/** 验证真实图表渲染中的逐行状态图例展示。 */
describe('真 echarts 画得出逐行状态没有', () => {
  /** 验证非就绪状态图例文本实际渲染进 SVG。 */
  it('非 ok 的那两条图例真的出现在 SVG 里，而不是被静默丢掉', () => {
    const view = viewOf(['ok', 'pending', 'error'])
    const svg = renderSvg(buildBarOption(CONFIG, view, THEME, () => ''))

    expect(svg).toContain('1# 线')
    expect(svg).toContain(`2# 线（${BAR_NOTES.pending}）`)
    expect(svg).toContain(`3# 线（${BAR_NOTES.error}）`)
  })

  /** 验证全部无数据时所有状态图例仍正常渲染。 */
  it('一行都画不出来时三条状态仍然全在图上：那时它们是屏上唯一的说明', () => {
    const view = viewOf(['error', 'error', 'pending'])
    const svg = renderSvg(buildBarOption(CONFIG, view, THEME, () => ''))

    for (const series of view.series) {
      expect(svg).toContain(series.legendName)
    }
  })

  /** 验证历史档失败空序列仍渲染状态图例。 */
  it('历史档的空序列同样画得出图例：那一条也是 data 为空的 series', () => {
    const config = { ...CONFIG, valueSource: 'history' }
    const view = buildBarViews({
      config,
      rows: [{ seriesPoints: [{ t: 1, v: 5 }] }, { seriesPoints: [] }],
      slots: {
        [barFieldKey(0, 'series')]: { state: 'ok' },
        [barFieldKey(1, 'series')]: { state: 'error' },
      },
    })
    const svg = renderSvg(buildBarOption(config, view, THEME, () => ''))

    expect(svg).toContain(`2# 线（${BAR_NOTES.error}）`)
  })

  /** 验证图例名称无对应系列时不会被渲染并触发告警。 */
  it('反证：名字对不上任何一条 series.name 的图例项根本不会被创建', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    const svg = renderSvg({
      legend: { data: [{ name: '接得上' }, { name: '对不上' }] },
      xAxis: { type: 'category', data: ['甲'] },
      yAxis: { type: 'value' },
      series: [{ type: 'bar', name: '接得上', data: [1] }],
    })

    expect(svg).toContain('接得上')
    expect(svg).not.toContain('对不上')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '对不上 series not exists. Legend data should be same with series name or data name.',
    )
  })
})
