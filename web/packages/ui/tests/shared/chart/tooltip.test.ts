/** @fileoverview 验证图表悬浮提示的文本转义、本地时间格式化、空值占位与数值精度契约。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTooltipFormatter } from '../../../src/shared/chart/tooltip'
import type { DtChartSeries } from '../../../src/shared/chart/series'

const SHANGHAI = 'Asia/Shanghai' // 固定测试时区
const STAMP = Date.UTC(2026, 7, 12, 2, 55) // 基准毫秒时间戳

/**
 * 构造用于提示格式化测试的系列对象。
 * @param name 系列显示名
 * @param unit 数值单位
 */
function series(name: string, unit: string): DtChartSeries {
  return { key: name, name, unit, axis: 'temperature', points: [] }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

/** 验证悬浮提示渲染器的转义、格式与容错契约。 */
describe('tooltip formatter', () => {
  /** 验证系列名中的 HTML 标记仅作为纯文本渲染。 */
  it('系列名里的标记只作为文本出现，不生成元素', () => {
    const evil = '<img src=x onerror="alert(1)">车间温度'
    const format = createTooltipFormatter([series(evil, '℃')])
    const node = format([
      { seriesIndex: 0, color: 'red', value: [STAMP, 21.5] },
    ])
    expect(node.querySelector('img')).toBeNull()
    expect(node.innerHTML).not.toContain('<img')
    expect(node.innerHTML).toContain('&lt;img')
    expect(node.textContent).toContain(evil)
  })

  /** 验证量纲中的 HTML 标记仅作为纯文本渲染。 */
  it('量纲里的标记同样只作为文本出现', () => {
    const format = createTooltipFormatter([series('温度', '<script>℃')])
    const node = format([{ seriesIndex: 0, value: [STAMP, 1] }])
    expect(node.querySelector('script')).toBeNull()
    expect(node.textContent).toContain('<script>℃')
  })

  /** 验证表头时间按当前本地时区格式化。 */
  it('表头是这一刻的本地时', () => {
    vi.stubEnv('TZ', SHANGHAI)
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ seriesIndex: 0, value: [STAMP, 21.5] }])
    expect(node.textContent).toContain('2026-08-12 10:55')
  })

  /** 验证数值读数附带对应量纲。 */
  it('读数带量纲', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ seriesIndex: 0, value: [STAMP, 21.5] }])
    expect(node.textContent).toContain('温度 21.5℃')
  })

  /** 验证空值读数渲染为断档符而非零。 */
  it('null 读数显示成断档符而不是 0', () => {
    const format = createTooltipFormatter([series('风机频率', 'Hz')])
    const node = format([{ seriesIndex: 0, value: [STAMP, null] }])
    expect(node.textContent).toContain('风机频率 —')
    expect(node.textContent).not.toContain('0Hz')
  })

  /** 验证色点沿用传入的系列颜色。 */
  it('色点取 echarts 已解析的系列色', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([
      { seriesIndex: 0, color: 'rgb(0, 206, 252)', value: [STAMP, 1] },
    ])
    const dot = node.querySelector('span')
    expect(dot?.style.color).toBe('rgb(0, 206, 252)')
  })

  /** 验证缺少系列颜色时回退为继承颜色。 */
  it('没给系列色时不写死一个颜色，交给继承', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ seriesIndex: 0, value: [STAMP, 1] }])
    expect(node.querySelector('span')?.style.color).toBe('inherit')
  })

  /** 验证系列下标越界时仍安全输出读数行。 */
  it('下标对不上任何系列时照样出行，不抛错', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ seriesIndex: 9, value: [STAMP, 3] }])
    expect(node.textContent).toContain('3')
  })

  /** 验证缺少系列下标时不误用首条系列名称。 */
  it('压根没给下标时同样出行，不去误取第一条系列的名字', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ value: [STAMP, 3] }])
    expect(node.textContent).toContain('3')
    expect(node.textContent).not.toContain('温度')
  })

  /** 验证非二元组数据值按缺失读数展示。 */
  it('value 不是 [时刻, 取值] 形状时按没有取值处理', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ seriesIndex: 0, value: 21.5 }])
    expect(node.textContent).toContain('温度 —')
  })

  /** 验证非数字读数按缺失读数展示。 */
  it('取值位不是数字时按没有取值处理', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([{ seriesIndex: 0, value: [STAMP, '21.5'] }])
    expect(node.textContent).toContain('温度 —')
  })

  /** 验证多条命中系列按条目逐行渲染。 */
  it('一次悬停命中多条系列就出多行', () => {
    const format = createTooltipFormatter([
      series('温度', '℃'),
      series('湿度', '%'),
    ])
    const node = format([
      { seriesIndex: 0, value: [STAMP, 21.5] },
      { seriesIndex: 1, value: [STAMP, 55] },
    ])
    expect(node.children).toHaveLength(3)
  })

  /** 验证空命中数组仅生成空内容表头。 */
  it('一条都没命中时只有一个空表头', () => {
    const format = createTooltipFormatter([series('温度', '℃')])
    const node = format([])
    expect(node.textContent).toBe('')
  })
})

/** 验证配置小数位数时按精度格式化且不修改原输入数组。 */
it('趋势提示按精度展示且输入读数保持不变', () => {
  const input = [STAMP, 24.896551724137932]
  const formatted = createTooltipFormatter([
    { ...series('温度', '℃'), decimals: 2 },
  ])
  expect(formatted([{ seriesIndex: 0, value: input }]).textContent).toContain(
    '24.90℃',
  )
  expect(input[1]).toBe(24.896551724137932)
})
