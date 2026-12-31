/**
 * @fileoverview 验证横向条形图缩放滑块不遮挡文字及峰形柱图顶点与基线对齐的渲染几何契约。
 */
import { BarChart, LineChart, PictorialBarChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it } from 'vitest'

import {
  BAR_ITEMS_KEY,
  BAR_VALUE_FIELD,
  barFieldKey,
  buildBarViews,
} from '../../../src/modules/bar-chart/bars'
import { buildBarOption } from '../../../src/modules/bar-chart/option'
import type { ChartTheme } from '../../../src/shared/chart/theme'

echarts.use([
  BarChart,
  LineChart,
  PictorialBarChart,
  DataZoomComponent,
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

const SIZE = { width: 720, height: 460 } // 渲染画布尺寸

// 横向条形图基础配置
const CONFIG = {
  [BAR_ITEMS_KEY]: [
    { name: '1# 线', unit: 't' },
    { name: '2# 线', unit: 't' },
  ],
  chartStyle: 'horizontal',
  showDataZoom: true,
  showValueLabel: true,
  precision: 0,
}

const READINGS = [128_000, 96_000] // 用于验证文字边界的大数值读数

/** 占位颜色解析器。 */
function resolve(): string {
  return ''
}

/**
 * 渲染横向条形图并返回 SVG 字符串。
 * @param grid 可选的绘图区边距覆盖项
 */
function render(grid: Record<string, unknown> = {}): string {
  const slots = Object.fromEntries(
    READINGS.map((_, index) => [
      barFieldKey(index, BAR_VALUE_FIELD),
      { state: 'ok' as const },
    ]),
  )
  const view = buildBarViews({
    config: CONFIG,
    rows: READINGS.map((value) => ({ [BAR_VALUE_FIELD]: value })),
    slots,
  })
  const option = buildBarOption(CONFIG, view, THEME, resolve)
  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    ...SIZE,
  })
  chart.setOption({
    ...option,
    grid: { ...(option.grid as Record<string, unknown>), ...grid },
  })
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/**
 * 提取竖向缩放滑块的左边界横坐标。
 * @param svg 渲染得到的 SVG 字符串
 */
function sliderLeft(svg: string): number {
  const shapes = [
    ...svg.matchAll(/transform="matrix\(0,[\d.]+,[\d.]+,0,([\d.]+),[\d.]+\)"/g),
  ].map((shape) => Number(shape[1]))
  return Math.min(...shapes)
}

/** 文本元素渲染的左右水平边界。 */
interface Ink {
  left: number
  right: number
  text: string
}

const CJK = /[\u3000-\u9fff\uff00-\uffef]/ // 中日韩全角字符正则

/**
 * 估算单段文本的渲染像素宽度。
 * @param text 文本内容
 * @param size 字体大小
 */
function inkWidth(text: string, size: number): number {
  return [...text].reduce(
    (sum, char) => sum + size * (CJK.test(char) ? 1 : 0.55),
    0,
  )
}

/**
 * 读取 SVG 标签中的指定属性值。
 * @param tag 标签属性文本
 * @param name 属性名称
 */
function attrOf(tag: string, name: string): string {
  return new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? ''
}

/**
 * 解析 SVG 中所有文本元素的水平边界信息。
 * @param svg 渲染得到的 SVG 字符串
 */
function inks(svg: string): Ink[] {
  return [...svg.matchAll(/<text([^>]*)>([^<]*)</g)].map((hit) => {
    const tag = hit[1] ?? ''
    const text = hit[2] ?? ''
    const size = Number(/font-size:(\d+)px/.exec(tag)?.[1] ?? 11)
    const at =
      Number(/translate\(([\d.-]+) /.exec(tag)?.[1] ?? 0) +
      Number(attrOf(tag, 'x') || 0)
    const width = inkWidth(text, size)
    const anchor = attrOf(tag, 'text-anchor')
    const left =
      anchor === 'middle' ? at - width / 2 : anchor === 'end' ? at - width : at
    return { left, right: left + width, text }
  })
}

/**
 * 筛选右边界超出滑块左沿的文本元素。
 * @param svg 渲染得到的 SVG 字符串
 */
function covered(svg: string): Ink[] {
  const left = sliderLeft(svg)
  return inks(svg).filter((ink) => ink.right > left)
}

/** 验证横向条形图竖滑块布局与防遮挡契约。 */
describe('横向条形档的竖滑块', () => {
  /** 验证横向条形图生成位于右侧的竖向滑块。 */
  it('真画出一条竖滑块，而不是在底下摆一条横的', () => {
    const svg = render()

    expect(Number.isFinite(sliderLeft(svg))).toBe(true)
    expect(sliderLeft(svg)).toBeGreaterThan(SIZE.width / 2)
  })

  /** 验证默认右侧留白下无文本被滑块遮挡。 */
  it('滑块底下一段文字都没压着：值轴刻度与柱面读数都收在它左边', () => {
    const svg = render()

    expect(inks(svg).length).toBeGreaterThan(4)
    expect(covered(svg)).toEqual([])
  })

  /** 验证右侧留白不足时检测到刻度被滑块遮挡。 */
  it('反证：右边只让 16 时，最右那一档刻度被压在滑块下', () => {
    expect(covered(render({ right: 16 })).length).toBeGreaterThan(0)
  })
})

/** 验证峰形柱图顶点与底部基线精确落在对应像素坐标。 */
it('峰顶落在实际读数的像素坐标，峰底与零线重合', () => {
  const samples = [
    { value: 92, color: '#3468dc' },
    { value: 78, color: '#258491' },
    { value: 46, color: '#a97443' },
    { value: 38, color: '#7761c0' },
  ]
  const config = {
    barShape: 'peak',
    animation: false,
    showLegend: false,
    [BAR_ITEMS_KEY]: samples.map(({ color }, index) => ({
      name: `工段 ${String(index + 1)}`,
      color,
    })),
  }
  const slots = Object.fromEntries(
    samples.map((_, index) => [
      barFieldKey(index, BAR_VALUE_FIELD),
      { state: 'ok' as const },
    ]),
  )
  const view = buildBarViews({
    config,
    slots,
    rows: samples.map(({ value }) => ({ value })),
  })
  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    width: 332,
    height: 218,
  })
  try {
    chart.setOption(buildBarOption(config, view, THEME, resolve))
    const display = chart.getZr().storage.getDisplayList(true)
    for (const [index, { value, color }] of samples.entries()) {
      const glyph = display.find(
        (item) => 'fill' in item.style && item.style.fill === color,
      )
      if (!glyph) throw new Error(`找不到第 ${String(index + 1)} 个工段的峰形`)
      const box = glyph.getBoundingRect().clone()
      const transform = glyph.getComputedTransform()
      if (transform) box.applyTransform(transform)
      const tip = chart.convertToPixel({ gridIndex: 0 }, [index, value])
      const base = chart.convertToPixel({ gridIndex: 0 }, [index, 0])
      if (!Array.isArray(tip) || !Array.isArray(base))
        throw new Error('坐标轴缺失')
      expect(
        Math.abs(box.x + box.width / 2 - Number(tip[0])),
      ).toBeLessThanOrEqual(1)
      expect(Math.abs(box.y - Number(tip[1]))).toBeLessThanOrEqual(1)
      expect(
        Math.abs(box.y + box.height - Number(base[1])),
      ).toBeLessThanOrEqual(1)
    }
  } finally {
    chart.dispose()
  }
})
