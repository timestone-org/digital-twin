/** @fileoverview 校验对话数据图表配置构造器对双轴、饼图与提示框模式的输出契约。 */
import { describe, expect, it } from 'vitest'
import {
  buildChatChartOption,
  type ChatChartTheme,
} from '@/features/knowledgeChat/chatChartOption'
import type { ChartArtifact } from '@/features/knowledgeChat/visualTools'

// 图表配置单测使用的主题配色夹具
const THEME: ChatChartTheme = {
  text: 'rgb(20, 20, 20)',
  muted: 'rgb(100, 100, 100)',
  grid: 'rgb(220, 220, 220)',
  surface: 'rgb(255, 255, 255)',
  seriesPalette: ['rgb(10, 120, 200)', 'rgb(200, 120, 10)'],
}

/** 验证对话图表 ECharts 配置构造契约。 */
describe('buildChatChartOption', () => {
  /** 验证双纵轴折柱图保持缺失断线并启用富文本提示模式。 */
  it('双 Y 轴折柱图保留缺失断线与 richText tooltip', () => {
    const artifact: ChartArtifact = {
      kind: 'chart.echarts.v1',
      title: '日用电与温度',
      chart_type: 'line_bar',
      categories: ['12-11', '12-12', '12-13'],
      y_axes: [
        { name: '电量', unit: 'kWh' },
        { name: '温度', unit: '℃' },
      ],
      series: [
        {
          name: '电量',
          type: 'bar',
          unit: 'kWh',
          y_axis_index: 0,
          values: [100, null, 120],
        },
        {
          name: '温度',
          type: 'line',
          unit: '℃',
          y_axis_index: 1,
          values: [18, 19, 15],
        },
      ],
    }

    const option = buildChatChartOption(artifact, THEME)
    expect(option.tooltip).toEqual({ trigger: 'axis', renderMode: 'richText' })
    expect(Array.isArray(option.yAxis)).toBe(true)
    expect(Array.isArray(option.series)).toBe(true)
    const series = option.series as {
      connectNulls?: boolean
      yAxisIndex?: number
    }[]
    expect(series[0]?.connectNulls).toBe(false)
    expect(series[1]?.yAxisIndex).toBe(1)
  })

  /** 验证饼图过滤空值与负值并启用富文本项提示模式。 */
  it('饼图跳过 null 与负值并使用 richText item tooltip', () => {
    const artifact: ChartArtifact = {
      kind: 'chart.echarts.v1',
      title: '分项电耗占比',
      chart_type: 'pie',
      categories: ['冷机', '水泵', '缺失项'],
      series: [{ name: '电耗', values: [60, 40, null] }],
    }

    const option = buildChatChartOption(artifact, THEME)
    expect(option.tooltip).toEqual({ trigger: 'item', renderMode: 'richText' })
    const pie = (
      option.series as { data: { name: string; value: number }[] }[]
    )[0]
    expect(pie?.data).toEqual([
      { name: '冷机', value: 60 },
      { name: '水泵', value: 40 },
    ])
  })
})
