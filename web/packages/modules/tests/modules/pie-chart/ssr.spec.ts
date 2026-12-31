/**
 * @fileoverview 验证构成环图在真实图表渲染下的逐片状态图例、右侧读数布局与窄幅自适应表现。
 */
import { PieChart } from 'echarts/charts'
import {
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components'
import { init, use, type ECharts } from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { buildPieOption } from '../../../src/modules/pie-chart/option'
import {
  buildSliceViews,
  SLICE_ITEMS_KEY,
  SLICE_NOTES,
  sliceFieldKey,
  type SliceView,
} from '../../../src/modules/pie-chart/slices'
import type { ChartTheme } from '../../../src/shared/chart/theme'

use([PieChart, LegendComponent, TooltipComponent, TitleComponent, SVGRenderer])

// 渲染测试用图表主题令牌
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

const CANVAS = { width: 640, height: 400 } // 默认渲染画布尺寸

// 测试用三片扇区配置
const THREE = [
  { name: '光伏', unit: 'kWh' },
  { name: '市电', unit: 'kWh' },
  { name: '储能', unit: 'kWh' },
]

const CONFIG = { [SLICE_ITEMS_KEY]: THREE, showLegend: true, precision: 0 } // 基础环图测试配置

/** 返回空色值字符串作为默认变量解析器。 */
function resolve(): string {
  return ''
}

/**
 * 将未知值收敛为普通对象记录。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值收敛为数组。
 * @param value 待转换的输入值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 按指定状态序列构建带读数的扇区视图列表。
 * @param states 按扇区顺序排列的状态列表
 * @param config 环图配置对象
 * @param firstValue 首片扇区起始读数
 */
function viewsOf(
  states: readonly ('ok' | 'pending' | 'error')[],
  config = CONFIG,
  firstValue = 30,
): SliceView[] {
  const slots: Record<string, { state: 'ok' | 'pending' | 'error' }> = {}
  states.forEach((state, index) => {
    slots[sliceFieldKey(index)] = { state }
  })
  return buildSliceViews({
    config,
    rows: states.map((_, index) => ({ value: firstValue + index })),
    slots,
  })
}

/**
 * 将图表配置渲染为 SVG 字符串。
 * @param option 环图渲染配置对象
 */
function renderSvg(option: Record<string, unknown>): string {
  const chart: ECharts = init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    ...CANVAS,
  })
  chart.setOption(option)
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/**
 * 根据扇区视图构建环图渲染配置对象。
 * @param views 扇区视图列表
 */
function optionOf(views: readonly SliceView[]): Record<string, unknown> {
  return asRecord(buildPieOption(CONFIG, views, THEME, resolve))
}

/**
 * 移除序列数据中值空的扇区并保留图例配置。
 * @param option 环图渲染配置对象
 */
function dropBlankSlices(
  option: Record<string, unknown>,
): Record<string, unknown> {
  const series = asRecord(asArray(option.series)[0])
  const kept = asArray(series.data).filter(
    (item) => asRecord(item).value !== null,
  )
  return { ...option, series: [{ ...series, data: kept }] }
}

/**
 * 收集画布中所有已绘制文本及其包围盒区域。
 * @param chart 已完成渲染的图表实例
 */
function drawnText(chart: ECharts) {
  return chart
    .getZr()
    .storage.getDisplayList(true)
    .flatMap((item) => {
      const label = asRecord(item.style).text
      if (item.type !== 'tspan' || typeof label !== 'string') return []
      const rect = item.getBoundingRect().clone()
      const transform = item.getComputedTransform()
      if (transform) rect.applyTransform(transform)
      return [{ label, rect }]
    })
}

/** 构成环图真实渲染的图例与自适应布局测试。 */
describe('真 echarts 画得出逐片状态没有', () => {
  /** 校验不同宽度下右侧图例均能完整展示读数与状态。 */
  it.each([148, 160, 250, 360])(
    '右侧图例在 %ipx 内显示读数和取数状态',
    (width) => {
      const config = {
        ...CONFIG,
        legendPosition: 'right',
        centerText: 'count',
        precision: 2,
        [SLICE_ITEMS_KEY]: [
          { name: '大型光伏发电系统的长图例名称', unit: 'kWh' },
          { name: '接入配网的市电计量系统', unit: 'kWh' },
          { name: '持续电力供应的储能系统', unit: 'kWh' },
        ],
      }
      const chart = init(null, undefined, {
        renderer: 'svg',
        ssr: true,
        width: 560,
        height: 160,
      })
      onTestFinished(() => chart.dispose())
      const views = viewsOf(['ok', 'pending', 'error'], config, 120.42)
      chart.setOption(buildPieOption(config, views, THEME, resolve))
      chart.resize({ width, height: 160 })

      const labels = drawnText(chart).map(({ label, rect }) => {
        expect(rect.x).toBeGreaterThanOrEqual(0)
        expect(rect.x + rect.width).toBeLessThanOrEqual(width)
        expect(rect.y).toBeGreaterThanOrEqual(0)
        expect(rect.y + rect.height).toBeLessThanOrEqual(160)
        return label
      })

      expect(labels.join(' ')).toContain('120.42kWh')
      expect(labels.join(' ')).toContain(SLICE_NOTES.pending)
      expect(labels.join(' ')).toContain(SLICE_NOTES.error)
    },
  )

  /** 校验窄幅环图完整保留大数值和环心并在加宽后恢复右侧图例。 */
  it.each([148, 160])(
    '窄幅 %ipx 环图保留完整大读数和环心，放宽后恢复右侧图例',
    (width) => {
      const config = {
        ...CONFIG,
        legendPosition: 'right',
        centerText: 'sum',
        precision: 2,
      }
      const normalWidth = 333
      const height = 160
      const chart = init(null, undefined, {
        renderer: 'svg',
        ssr: true,
        width: normalWidth,
        height,
      })
      onTestFinished(() => chart.dispose())
      const views = viewsOf(['ok', 'pending', 'error'], config, 12345678.9)
      chart.setOption(buildPieOption(config, views, THEME, resolve))
      chart.resize({ width, height })

      const text = drawnText(chart)
      for (const label of [
        '12345678.9kWh',
        SLICE_NOTES.pending,
        SLICE_NOTES.error,
      ]) {
        const found = text.find((item) => item.label.includes(label))
        expect(found, label).toBeDefined()
        expect(found?.rect.y).toBeGreaterThan(height / 2)
      }
      for (const { rect } of text) {
        expect(rect.x).toBeGreaterThanOrEqual(0)
        expect(rect.x + rect.width).toBeLessThanOrEqual(width)
        expect(rect.y).toBeGreaterThanOrEqual(0)
        expect(rect.y + rect.height).toBeLessThanOrEqual(height)
      }
      const title = text.find((item) => item.label === '12345678.9')
      if (!title) throw new Error('环心读数没有绘制')
      expect(
        Math.abs(title.rect.x + title.rect.width / 2 - width / 2),
      ).toBeLessThanOrEqual(6)

      chart.resize({ width: normalWidth, height })
      const pending = drawnText(chart).find((item) =>
        item.label.includes(SLICE_NOTES.pending),
      )
      expect(pending?.rect.x).toBeGreaterThan(normalWidth / 2)
    },
  )

  /** 校验异常状态扇区的说明图例在渲染输出中完整呈现。 */
  it('非 ok 的那两片，带原因的图例名真的出现在 SVG 里', () => {
    const svg = renderSvg(optionOf(viewsOf(['ok', 'pending', 'error'])))

    expect(svg).toContain('光伏')
    expect(svg).toContain(`市电（${SLICE_NOTES.pending}）`)
    expect(svg).toContain(`储能（${SLICE_NOTES.error}）`)
  })

  /** 校验剔除无读数占位扇区会导致对应状态图例无法渲染。 */
  it('反证：名字只挂在 legend.data 上、不在 series.data 里时，那两条一个字都画不出来', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    const views = viewsOf(['ok', 'pending', 'error'])
    const svg = renderSvg(dropBlankSlices(optionOf(views)))

    expect(svg).toContain('光伏')
    expect(svg).not.toContain(`市电（${SLICE_NOTES.pending}）`)
    expect(svg).not.toContain(`储能（${SLICE_NOTES.error}）`)
    expect(warn.mock.calls).toEqual([
      [
        expect.stringContaining(
          `市电（${SLICE_NOTES.pending}） series not exists.`,
        ),
      ],
      [
        expect.stringContaining(
          `储能（${SLICE_NOTES.error}） series not exists.`,
        ),
      ],
    ])
  })
})
