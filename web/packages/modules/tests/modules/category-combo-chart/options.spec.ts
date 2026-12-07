/** @fileoverview 检查类目、缺测、双轴与图例数据的对应关系。 */
import { describe, expect, it } from 'vitest'
import { categoryOption } from '../../../src/modules/category-combo-chart/options'

describe('类目组合图', () => {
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
