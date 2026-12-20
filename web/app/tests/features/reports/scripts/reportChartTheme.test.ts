/** @fileoverview 验证报告图表主题配置的坐标轴、图例、饼图与缺失值口径。 */
import { expect, it } from 'vitest'
import {
  REPORT_PRINT_COLORS,
  chartFrame,
  hasChartData,
  hasLegend,
  labelStep,
  reportChartOption,
} from '@/features/reports/scripts/reportChartTheme'
import { paperFontStack } from '@/pages/Reports/Editor/scripts/paperFont'

// 测试用折线图节点样例。
const LINE = {
  kind: 'line',
  categories: ['2026-01', '2026-02'],
  series: [{ name: '电量', points: [], values: ['1.5', null] }],
}

/** 验证横轴类目直接透传且缺失值保留断点。 */
it('横轴直接使用服务端格式化好的类目，缺值保留断点', () => {
  const option = reportChartOption(LINE, REPORT_PRINT_COLORS)
  expect(option.xAxis).toMatchObject({
    type: 'category',
    data: ['2026-01', '2026-02'],
  })
  expect(option.series).toEqual([
    expect.objectContaining({ type: 'line', data: [1.5, null] }),
  ])
  expect(option.legend).toMatchObject({ show: false })
})

/** 验证仅多序列与饼图显示图例。 */
it('多序列与饼图才显示图例，与 Word 一致', () => {
  expect(hasLegend(LINE)).toBe(false)
  expect(hasLegend({ ...LINE, series: [...LINE.series, ...LINE.series] })).toBe(
    true,
  )
  expect(hasLegend({ kind: 'pie', series: LINE.series })).toBe(true)
})

/** 验证饼图仅渲染正值扇区并显示百分比标签。 */
it('饼图只画正值扇区并显示百分比', () => {
  const option = reportChartOption(
    {
      kind: 'pie',
      categories: ['电', '水', '气'],
      series: [{ name: '构成', points: [], values: ['3', null, '-1'] }],
    },
    REPORT_PRINT_COLORS,
  )
  expect(option.series).toEqual([
    expect.objectContaining({
      type: 'pie',
      data: [{ name: '电', value: 3 }],
      label: expect.objectContaining({ formatter: '{d}%' }),
    }),
  ])
})

/** 验证缺少类目的历史数据按时间并集对齐。 */
it('缺类目的旧回执按时刻并集对齐', () => {
  const frame = chartFrame({
    kind: 'line',
    series: [
      { name: 'a', points: [{ ts: '2026-01-02T00:00:00Z', value: '2' }] },
      { name: 'b', points: [{ ts: '2026-01-01T00:00:00Z', value: '1' }] },
    ],
  })
  expect(frame.categories).toEqual([
    '2026-01-01T00:00:00Z',
    '2026-01-02T00:00:00Z',
  ])
  expect(frame.series.map((item) => item.values)).toEqual([
    [null, 2],
    [1, null],
  ])
  expect(hasChartData({ kind: 'line', series: [] })).toBe(false)
})

/** 验证中文字体名补齐回退字体且缺省为宋体。 */
it('中文字体名补上系统同款回落，缺省为宋体', () => {
  expect(paperFontStack('')).toBe(
    '"宋体", "SimSun", "Songti SC", "STSong", serif',
  )
  expect(paperFontStack('Arial')).toBe('"Arial", sans-serif')
})

/** 验证横轴标签间隔与纵轴缩放配置符合报告口径。 */
it('横轴标签间隔、柱宽与饼图百分比位数按 Word 口径', () => {
  expect([1, 6, 7, 30].map(labelStep)).toEqual([1, 1, 2, 5])
  const option = reportChartOption(
    { ...LINE, categories: Array.from({ length: 30 }, (_, day) => `${day}`) },
    REPORT_PRINT_COLORS,
  )
  expect(option.xAxis).toMatchObject({ axisLabel: { interval: 4 } })
  expect(option.yAxis).not.toHaveProperty('scale')
})

/** 验证空字符串与空白串按缺失值处理且保留真实零值。 */
it('空串与纯空白串按断档 null 处理，真实零值保持为 0', () => {
  const frame = chartFrame({
    kind: 'line',
    categories: ['A', 'B', 'C', 'D', 'E'],
    series: [
      { name: '电量', points: [], values: ['', '   ', '0', '0.0', '2.5'] },
    ],
  })
  expect(frame.series[0]?.values).toEqual([null, null, 0, 0, 2.5])

  const legacy = chartFrame({
    kind: 'line',
    series: [
      {
        name: '电流',
        points: [
          { ts: '2026-01-01T00:00:00Z', value: '' },
          { ts: '2026-01-02T00:00:00Z', value: ' \t ' },
          { ts: '2026-01-03T00:00:00Z', value: '0' },
        ],
      },
    ],
  })
  expect(legacy.series[0]?.values).toEqual([null, null, 0])

  expect(
    hasChartData({
      kind: 'line',
      categories: ['A', 'B'],
      series: [{ name: '空序列', points: [], values: ['', '   '] }],
    }),
  ).toBe(false)
  expect(
    hasChartData({
      kind: 'line',
      categories: ['A'],
      series: [{ name: '零值序列', points: [], values: ['0'] }],
    }),
  ).toBe(true)
})
