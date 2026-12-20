/** @fileoverview 检查类目、缺测、双轴与图例数据的对应关系。 */
import { describe, expect, it } from 'vitest'
import { categoryOption } from '../../../src/modules/category-combo-chart/options'

/** 类目组合图选项构建测试。 */
describe('类目组合图', () => {
  /** 验证缺测占位与双数值轴系列映射。 */
  it('缺测占原类目位置，两条系列可使用不同数值轴', () => {
    const option = categoryOption({
      categories: '初诊\n复诊|周二\n结案',
      leftMax: 18,
      rightMax: 115,
      series: [
        { kind: 'bar', values: '40,,78', axis: 'right', barGapPercent: 150 },
        {
          kind: 'area',
          values: '3,null,7',
          fillOpacity: 0.2,
          symbolColor: '#eee',
        },
      ],
    })
    expect(option).toMatchObject({
      xAxis: { data: ['初诊', '复诊\n周二', '结案'] },
      yAxis: [{ max: 18 }, { max: 115 }],
      series: [
        { type: 'bar', data: [40, null, 78], yAxisIndex: 1, barGap: '150%' },
        {
          type: 'line',
          data: [3, null, 7],
          areaStyle: { opacity: 0.2 },
          itemStyle: { color: '#eee' },
        },
      ],
    })
  })
  /** 验证单轴布局与超长系列截断行为。 */
  it('只有左轴时留出单轴布局，长系列截到类目数', () => {
    expect(
      categoryOption({
        categories: '一\n二',
        series: [{ kind: 'line', values: '0,1,2' }],
      }),
    ).toMatchObject({
      yAxis: [{ position: 'left' }],
      series: [{ data: [0, 1] }],
    })
  })
})

/** 验证右轴虚线样式、轴线色与渐变偏移修正。 */
it('右轴虚线沿用显式轴线颜色，渐变终点不早于起点', () => {
  const option = categoryOption({
    categories: '甲\n乙',
    gridAxis: 'right',
    gridDashed: true,
    gridDashLength: 5,
    axisBold: true,
    axisLineColor: '#cfe8ff',
    leftStep: 2,
    series: [
      {
        kind: 'bar',
        axis: 'right',
        values: '3',
        color: '#123456',
        endColor: '#654321',
        gradientStart: 0.7,
        gradientEnd: 0.2,
      },
      {
        kind: 'area',
        values: '2,4',
        smooth: true,
        tension: 0.3,
        endColor: '#263445',
      },
    ],
  })
  expect(option).toMatchObject({
    xAxis: {
      axisLabel: { fontWeight: 'bold' },
      axisLine: { lineStyle: { color: '#cfe8ff' } },
    },
    yAxis: [
      { interval: 2, splitLine: { show: false } },
      { splitLine: { show: true, lineStyle: { type: [5, 5] } } },
    ],
    series: [
      {
        data: [3, null],
        itemStyle: {
          color: {
            colorStops: [
              { offset: 0.7, color: '#123456' },
              { offset: 0.7, color: '#654321' },
            ],
          },
        },
      },
      { smooth: 0.3 },
    ],
  })
})

/** 验证主题色变量解析与空值默认色回退。 */
it('解析 CSS 变量色值并在清空颜色时回退默认有效色，不把裸变量传给 Canvas', () => {
  const vars: Record<string, string> = {
    '--accent-primary': '#00d4ff',
    '--accent-secondary': '#7c3aed',
    '--border-default': '#334155',
    '--text-primary': '#f8fafc',
  }
  const option = categoryOption(
    {
      categories: '甲\n乙',
      axisLineColor: '',
      gridColor: '--border-default',
      labelColor: 'var(--text-primary)',
      series: [
        {
          kind: 'bar',
          values: '10,20',
          color: '--accent-primary',
          endColor: 'var(--accent-secondary)',
        },
        {
          kind: 'line',
          values: '5,15',
          color: '',
          symbolColor: 'var(--missing-var)',
        },
      ],
    },
    (name) => vars[name] ?? '',
  )
  expect(option).toMatchObject({
    xAxis: {
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#f8fafc' },
    },
    yAxis: [
      {
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#f8fafc' },
        splitLine: { lineStyle: { color: '#334155' } },
      },
    ],
    series: [
      {
        itemStyle: {
          color: {
            colorStops: [
              { offset: 0, color: '#00d4ff' },
              { offset: 1, color: '#7c3aed' },
            ],
          },
        },
      },
      {
        lineStyle: { color: '#26c8ef' },
        itemStyle: { color: '#26c8ef' },
      },
    ],
  })
})
