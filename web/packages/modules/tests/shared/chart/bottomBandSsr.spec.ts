/** @fileoverview 验证图表底部图例与横向缩放条在 SVG 渲染下的纵向布局不重叠契约。 */
import { BarChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
} from 'echarts/components'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it } from 'vitest'

import {
  bottomBand,
  cartesianGrid,
  categoryAxis,
  dataZoomSlider,
  legendStyle,
  valueAxis,
  type OptionFragment,
} from '../../../src/shared/chart/chartKit'
import type { ChartTheme } from '../../../src/shared/chart/theme'

echarts.use([
  BarChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  SVGRenderer,
])

// 测试用图表主题色
const THEME: ChartTheme = {
  palette: ['#4f8cff', '#3ec98a', '#f2b544'],
  text: '#222222',
  textMuted: '#888888',
  axisLine: '#cccccc',
  splitLine: '#eeeeee',
  accent: '#4f8cff',
  idle: '#999999',
  tooltipBg: '#ffffff',
  tooltipBorder: '#dddddd',
}

const PRESET = { width: 640, height: 360 } // 预设图表画布尺寸

const WIDE = { width: 720, height: 460 } // 较大图表画布尺寸

/** 元素纵向起止坐标范围。 */
interface Span {
  top: number
  bottom: number
}

/**
 * 计算缩放滑块在 SVG 中的纵向范围。
 * @param svg 渲染生成的 SVG 字符串
 */
function sliderSpan(svg: string): Span {
  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  const shapes = svg.matchAll(
    /<path d="([^"]*)" transform="matrix\(-?[\d.]+,0,0,(-[\d.]+),[\d.-]+,([\d.-]+)\)"/g,
  )
  for (const shape of shapes) {
    const scale = Math.abs(Number(shape[2]))
    const foot = Number(shape[3])
    const ys = [...(shape[1] ?? '').matchAll(/l-?[\d.]+ (-?[\d.]+)/g)].map(
      (hit) => Math.abs(Number(hit[1])),
    )
    const height = scale * Math.max(0, ...ys)
    top = Math.min(top, foot - height)
    bottom = Math.max(bottom, foot)
  }
  return { top, bottom }
}

/**
 * 提取类目轴刻度文本的顶部纵坐标。
 * @param svg 渲染生成的 SVG 字符串
 */
function tickTops(svg: string): number[] {
  const glyphs = svg.matchAll(
    /<text[^>]*transform="translate\([\d.]+ ([\d.]+)\)"[^>]*>([^<]*)</g,
  )
  return [...glyphs]
    .filter((glyph) => ['一', '二', '三'].includes(glyph[2] ?? ''))
    .map((glyph) => Number(glyph[1]))
}

/**
 * 计算图例区域在 SVG 中的纵向范围。
 * @param svg 渲染生成的 SVG 字符串
 */
function legendSpan(svg: string): Span {
  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  const items = svg.matchAll(
    /<path d="M0 (-?[\d.]+)l[\d.]+ 0l0 ([\d.]+)[^"]*" transform="translate\([\d.]+ ([\d.]+)\)"[^>]*ecmeta_ssr_type="legend"/g,
  )
  for (const item of items) {
    const head = Number(item[3]) + Number(item[1])
    top = Math.min(top, head)
    bottom = Math.max(bottom, head + Number(item[2]))
  }
  return { top, bottom }
}

/**
 * 构造包含图例与横向缩放条的柱状图配置。
 * @param slider 缩放条配置片段列表
 * @param grid 绘图区配置片段
 * @param fontSize 图例字号
 */
function optionOf(
  slider: OptionFragment[],
  grid: OptionFragment,
  fontSize: number,
): Record<string, unknown> {
  return {
    grid,
    legend: legendStyle(THEME, { fontSize, data: [{ name: '甲线' }] }),
    dataZoom: slider,
    xAxis: [categoryAxis(THEME, ['一', '二', '三'])],
    yAxis: [valueAxis(THEME, {})],
    series: [{ type: 'bar', name: '甲线', data: [12, 20, 8] }],
  }
}

/**
 * 将图表配置渲染为 SVG 字符串。
 * @param option 图表配置对象
 * @param size 画布宽高尺寸
 */
function render(
  option: Record<string, unknown>,
  size: { width: number; height: number },
): string {
  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    ...size,
  })
  chart.setOption(option)
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/**
 * 按底部安全带计算结果生成防重叠图表配置。
 * @param fontSize 图例字号
 */
function tidy(fontSize: number): Record<string, unknown> {
  const band = bottomBand({ legend: true, legendFontSize: fontSize })
  return optionOf(
    dataZoomSlider(THEME, { bottom: band.zoom }),
    cartesianGrid({ legend: true, bottom: band.grid }),
    fontSize,
  )
}

/** 验证图例与横向缩放条同时置于底部时的布局关系。 */
describe('图例与横向缩放条同摆底部', () => {
  /** 验证不同尺寸画布下缩放条位于图例上方且不重叠。 */
  it('滑块整条落在图例之上，一个像素都不压到图例的字', () => {
    for (const size of [PRESET, WIDE]) {
      const svg = render(tidy(11), size)

      expect(sliderSpan(svg).bottom).toBeLessThanOrEqual(legendSpan(svg).top)
    }
  })

  /** 验证图例字号增大后缩放条仍保持在图例上方。 */
  it('图例字号调大也不重叠：那条带子是跟着字号算出来的', () => {
    const svg = render(tidy(24), WIDE)

    expect(sliderSpan(svg).bottom).toBeLessThanOrEqual(legendSpan(svg).top)
  })

  /** 验证类目轴刻度未进入缩放条区域。 */
  it('绘图区跟着让开：类目刻度一段都没画到滑块底下去', () => {
    const svg = render(tidy(11), WIDE)
    const top = sliderSpan(svg).top

    expect(tickTops(svg)).toHaveLength(3)
    for (const y of tickTops(svg)) expect(y).toBeLessThan(top)
  })

  /** 验证未留出底部间距时缩放条会压住图例区域。 */
  it('反证：滑块贴底摆时，它整条压在图例的字上', () => {
    const stacked = optionOf(
      dataZoomSlider(THEME),
      cartesianGrid({ legend: true, bottom: 34 }),
      11,
    )
    const svg = render(stacked, WIDE)

    expect(sliderSpan(svg).bottom).toBeGreaterThan(legendSpan(svg).top)
  })
})
