/** @fileoverview 报告试算的空数据和降级结果呈现。 */
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import type { ReportPreview } from '@dt/contracts'

import PreviewPanel from '@/pages/Reports/Editor/components/PreviewPanel.vue'

const preview: ReportPreview = {
  is_valid: true,
  period: '2026-03',
  timezone: 'Asia/Shanghai',
  metrics: [],
  warnings: [],
  nodes: {
    chart: {
      kind: 'line',
      title: '空图表',
      series: [{ name: '供水温度', points: [] }],
    },
    table: {
      kind: 'dsTable',
      title: '空表格',
      columns: ['时间', 'F1'],
      rows: [],
    },
    condition: { kind: 'condText', text: '' },
  },
}

/** 验证空数据的图表和表格展示缺省提示。 */
it('图表和表格没有数据时不留空白卡片', () => {
  const wrapper = mount(PreviewPanel, { props: { preview } })

  expect(wrapper.text().match(/当前报告期暂无可展示数据/g)).toHaveLength(2)
})

/** 验证有数据的图表和表格交给对应渲染器展示。 */
it('有数据时把图表和表格交给各自的渲染器', () => {
  const populated: ReportPreview = {
    ...preview,
    nodes: {
      chart: {
        kind: 'line',
        title: '趋势',
        series: [
          {
            name: '供水温度',
            points: [{ ts: '2026-03-01T00:00:00Z', value: '18.5' }],
          },
        ],
      },
      table: {
        kind: 'dsTable',
        title: '明细',
        columns: ['时间', 'F1'],
        rows: [['2026-03-01', '18.5']],
      },
    },
  }
  const wrapper = mount(PreviewPanel, {
    props: { preview: populated },
    global: {
      stubs: {
        ReportChart: { template: '<div data-test="chart" />' },
        ReportTable: { template: '<div data-test="table" />' },
      },
    },
  })

  expect(wrapper.find('[data-test="chart"]').exists()).toBe(true)
  expect(wrapper.find('[data-test="table"]').exists()).toBe(true)
  expect(wrapper.text()).not.toContain('当前报告期暂无可展示数据')
})

/** 验证无效、缺失和陈旧指标展示对应提示。 */
it('无效、缺失和陈旧的指标有明确提示', () => {
  const wrapper = mount(PreviewPanel, {
    props: {
      preview: {
        ...preview,
        is_valid: false,
        metrics: [
          { name: '接口能耗', value: null, error: '字段未找到' },
          { name: '旧读数', value: '20', is_stale: true },
        ],
      },
    },
  })
  expect(wrapper.text()).toContain('数据核对未通过')
  expect(wrapper.text()).toContain('字段未找到')
  expect(wrapper.text()).toContain('使用了报告期之前的数据')
})

/** 验证未插入正文的 API 来源展示映射样例与核对时间。 */
it('API 来源即使未插入正文也展示映射样例与核对时间', () => {
  const wrapper = mount(PreviewPanel, {
    props: {
      preview: {
        ...preview,
        checked_at: '2026-03-01T00:00:00Z',
        api_results: [
          {
            source_code: 'energy',
            name: '能耗接口',
            row_count: 20,
            columns: ['电量'],
            rows: [['12.5']],
          },
          {
            source_code: 'empty',
            name: '空接口',
            row_count: 0,
            columns: ['电量'],
            rows: [],
          },
        ],
      },
    },
    global: {
      stubs: {
        ReportTable: { props: ['node'], template: '<p>{{ node.rows }}</p>' },
      },
    },
  })
  expect(wrapper.text()).toContain('API · 能耗接口')
  expect(wrapper.text()).toContain('本次获取 20 行')
  expect(wrapper.text()).toContain('12.5')
  expect(wrapper.text()).toContain('核对时间')
  expect(wrapper.text()).toContain('本期暂无匹配数据')
})

/** 验证指标数值按两位小数显示并在悬停保留全精度。 */
it('⚠ 指标值按两位小数给人看，全精度留在悬停里', () => {
  const wrapper = mount(PreviewPanel, {
    props: {
      preview: {
        ...preview,
        nodes: {},
        metrics: [
          {
            name: '本期平均温度',
            value: '25.58516091132809519230769231',
            value_kind: 'number',
          },
          { name: '班组', value: '甲班', value_kind: 'text' },
        ],
      },
    },
  })
  expect(wrapper.text()).toContain('本期平均温度：25.59')
  expect(wrapper.text()).not.toContain('25.585160911')
  expect(wrapper.text()).toContain('班组：甲班')
  expect(wrapper.html()).toContain('25.58516091132809519230769231')
  wrapper.unmount()
})

/** 验证取数失败的 API 来源直接展示失败原因。 */
it('⚠ 取数失败的 API 来源报出原因，不说成「已返回、暂无匹配数据」', () => {
  const wrapper = mount(PreviewPanel, {
    props: {
      preview: {
        ...preview,
        is_valid: false,
        api_results: [
          {
            source_code: 'broken',
            name: '能管月度能耗',
            row_count: 0,
            columns: [],
            rows: [],
            error: '数据来源「能管月度能耗」：API 取数超时，请稍后重试',
          },
        ],
      },
    },
  })
  const card = wrapper.text()
  expect(card).toContain('API · 能管月度能耗')
  expect(card).toContain('API 取数超时')
  expect(card).not.toContain('本次获取')
  expect(card).not.toContain('API 已返回')
  wrapper.unmount()
})

/** 验证空串与空白数值指标显示缺测占位而真实零值正常显示。 */
it('空串与纯空白数值指标显示为缺测占位「—」，真实零值仍按 0.00 显示', () => {
  const wrapper = mount(PreviewPanel, {
    props: {
      preview: {
        ...preview,
        nodes: {
          blankChart: {
            kind: 'line',
            title: '空白值图表',
            categories: ['01', '02'],
            series: [{ name: '功率', points: [], values: ['', '   '] }],
          },
        },
        metrics: [
          { name: '空串指标', value: '', value_kind: 'number' },
          { name: '空白指标', value: '   ', value_kind: 'number' },
          { name: '整数零', value: '0', value_kind: 'number' },
          { name: '小数零', value: '0.0', value_kind: 'number' },
          { name: '布尔假', value: false, value_kind: 'boolean' },
        ],
      },
    },
  })
  expect(wrapper.text()).toContain('空串指标：—')
  expect(wrapper.text()).toContain('空白指标：—')
  expect(wrapper.text()).toContain('整数零：0.00')
  expect(wrapper.text()).toContain('小数零：0.00')
  expect(wrapper.text()).toContain('布尔假：false')
  expect(wrapper.text()).toContain('当前报告期暂无可展示数据')
  const spans = wrapper.findAll('span[title]')
  expect(spans.map((span) => span.attributes('title'))).toEqual([
    '0',
    '0.0',
    'false',
  ])
  wrapper.unmount()
})

/** 验证采集来源展示数据行数、空数据提示与失败原因。 */
it('采集来源展示数据行数、空数据提示与失败原因', () => {
  const wrapper = mount(PreviewPanel, {
    props: {
      preview: {
        ...preview,
        nodes: {},
        collect_results: [
          {
            source_code: 'live_power',
            name: '实时功率',
            row_count: 15,
            columns: ['时间', '功率 (kW)'],
            rows: [['2026-03-01 08:00', '128.4']],
          },
          {
            source_code: 'empty_arc',
            name: '空归档',
            row_count: 0,
            columns: ['时间', '温度'],
            rows: [],
          },
          {
            source_code: 'broken_arc',
            name: '故障归档',
            row_count: 0,
            columns: [],
            rows: [],
            error: '归档数据库只读连接未配置',
          },
        ],
      },
    },
    global: {
      stubs: {
        ReportTable: { props: ['node'], template: '<p>{{ node.rows }}</p>' },
      },
    },
  })
  expect(wrapper.text()).toContain('采集 · 实时功率')
  expect(wrapper.text()).toContain('本次获取 15 行')
  expect(wrapper.text()).toContain('128.4')
  expect(wrapper.text()).toContain('采集 · 空归档')
  expect(wrapper.text()).toContain('本期暂无采集数据')
  expect(wrapper.text()).toContain('采集 · 故障归档')
  expect(wrapper.text()).toContain('归档数据库只读连接未配置')
  wrapper.unmount()
})
