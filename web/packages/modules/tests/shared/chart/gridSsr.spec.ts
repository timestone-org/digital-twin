/**
 * @fileoverview 笛卡尔图表轴标签与绘图区边界的真实 ECharts 渲染契约测试。
 */
import { BarChart } from 'echarts/charts'
import { GridComponent } from 'echarts/components'
import * as echarts from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  cartesianGrid,
  categoryAxis,
  valueAxis,
} from '../../../src/shared/chart/chartKit'
import type { ChartTheme } from '../../../src/shared/chart/theme'

echarts.use([BarChart, GridComponent, SVGRenderer])

// 真渲染测量字宽用的主题色配置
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

const CATEGORIES = ['甲线', '乙线', '丙线'] // 示例类目名称
const READINGS = [12_345, 8_000, 3_000] // 示例系列读数

const TOP_TICK = '14,000' // 纵轴最高刻度标签

const AXIS_NAME = '发电量千瓦时' // 纵轴名称文案

/** SVG 里的一段文字与它的落点。 */
interface Glyph {
  x: number
  y: number
  text: string
}

/**
 * 生成带单位的较长刻度文字。
 * @param value 刻度数值
 */
function longTick(value: number): string {
  return `${value.toFixed(3)} 千瓦时`
}

/**
 * 将给定的绘图区配置渲染为 SVG 字符串。
 * @param grid 绘图区配置片段
 * @param size 画布尺寸
 * @param longLabels 是否使用带单位的长刻度文字
 */
function renderSvg(
  grid: Record<string, unknown>,
  size: { width: number; height: number },
  longLabels = false,
): string {
  const chart = echarts.init(null, null, {
    renderer: 'svg',
    ssr: true,
    ...size,
  })
  chart.setOption({
    grid,
    xAxis: [categoryAxis(THEME, CATEGORIES)],
    yAxis: [
      valueAxis(THEME, {
        name: AXIS_NAME,
        ...(longLabels ? { axisLabelFormatter: longTick } : {}),
      }),
    ],
    series: [{ type: 'bar', data: READINGS }],
  })
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/**
 * 从 SVG 文本中提取所有文字节点及其坐标。
 * @param svg 渲染得到的 SVG 字符串
 */
function glyphsOf(svg: string): Glyph[] {
  const pattern =
    /<text[^>]*transform="translate\((-?[\d.]+) (-?[\d.]+)\)"[^>]*>([^<]*)</g
  return [...svg.matchAll(pattern)].map((hit) => ({
    x: Number(hit[1]),
    y: Number(hit[2]),
    text: hit[3] ?? '',
  }))
}

/**
 * 筛选坐标超出画布范围的文字节点。
 * @param svg 渲染得到的 SVG 字符串
 * @param size 画布尺寸
 */
function outside(
  svg: string,
  size: { width: number; height: number },
): Glyph[] {
  return glyphsOf(svg).filter(
    (glyph) =>
      glyph.x < 0 ||
      glyph.y < 0 ||
      glyph.x > size.width ||
      glyph.y > size.height,
  )
}

/**
 * 提取 SVG 中柱状图路径的柱宽。
 * @param svg 渲染得到的 SVG 字符串
 */
function barWidth(svg: string): number {
  const hit = /<path d="M-?[\d.]+ -?[\d.]+l(-?[\d.]+) 0/.exec(svg)
  return hit ? Number(hit[1]) : 0
}

const WIDE = { width: 640, height: 400 } // 宽画布测试尺寸
const NARROW = { width: 120, height: 100 } // 窄画布测试尺寸

/** 校验 cartesianGrid 生成的绘图区边界与标签容纳行为。 */
describe('cartesianGrid 出的绘图区', () => {
  /** 验证纵轴最高刻度完整出现在渲染结果中。 */
  it('纵轴最大的那一档刻度真的画在 SVG 里', () => {
    const svg = renderSvg(cartesianGrid(), WIDE)

    expect(svg).toContain(TOP_TICK)
  })

  /** 验证宽窄画布下刻度文字与轴名均未越出画布边界。 */
  it('刻度文字与轴名一个都没跑到画布外', () => {
    for (const size of [WIDE, NARROW]) {
      expect(outside(renderSvg(cartesianGrid(), size), size)).toEqual([])
    }
  })

  /** 验证长刻度文字在窄画布下仍为柱体保留有效绘制宽度。 */
  it('刻度文字长到快摆不下时绘图区也没被挤没：柱子还有宽度', () => {
    expect(barWidth(renderSvg(cartesianGrid(), NARROW, true))).toBeGreaterThan(
      0,
    )
  })

  /** 验证默认绘图区配置不再输出已弃用的 containLabel 属性。 */
  it('不再写作废了的 containLabel', () => {
    expect('containLabel' in cartesianGrid()).toBe(false)
  })

  /** 验证使用旧版 containLabel 时窄画布柱体宽度归零并产生告警。 */
  it('反证：改回 containLabel，同一张窄图上的柱子一根都不剩', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    onTestFinished(() => log.mockRestore())

    const legacy = {
      top: 16,
      right: 16,
      bottom: 6,
      left: 6,
      containLabel: true,
    }

    expect(barWidth(renderSvg(legacy, NARROW, true))).toBe(0)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('Specified `grid.containLabel`'),
    )
  })

  /** 验证关闭外边界约束时轴名会越出画布范围。 */
  it('反证：不收字时轴名会被画到画布外，这几条断言才是有牙的', () => {
    const loose = { ...cartesianGrid(), outerBoundsMode: 'none' }

    expect(outside(renderSvg(loose, WIDE), WIDE)).not.toEqual([])
  })

  /** 验证禁用收字选项时省略 outerBoundsMode 且文字仍保持在画布内。 */
  it('关掉收字的族交回 echarts 缺省：轴文字仍被画布兜着，越不出去', () => {
    const opened = cartesianGrid({ labelsInside: false, left: 44 })

    expect('outerBoundsMode' in opened).toBe(false)
    expect(outside(renderSvg(opened, WIDE), WIDE)).toEqual([])
  })
})
