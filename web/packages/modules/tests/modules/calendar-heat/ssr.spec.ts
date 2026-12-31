/**
 * @fileoverview 验证日历热力在真实图表渲染下的状态标题可见性、网格占位、月名本地化与空画布契约。
 */
import { describe, expect, it } from 'vitest'

import {
  buildMetricViews,
  METRIC_ITEMS_KEY,
  metricFieldKey,
  type MetricView,
} from '../../../src/modules/calendar-heat/days'
import { buildCalendarOption } from '../../../src/modules/calendar-heat/option'
import type { ChartTheme } from '../../../src/shared/chart/theme'

// 渲染测试主题色表
const THEME: ChartTheme = {
  palette: ['#4f8cff', '#3ec98a', '#f2b544', '#ef5f5f', '#9b6cff', '#8b93a7'],
  text: '#e6eaf2',
  textMuted: '#8b93a7',
  axisLine: '#2b3242',
  splitLine: '#20242f',
  accent: '#4f8cff',
  idle: '#8b93a7',
  tooltipBg: '#161a23',
  tooltipBorder: '#39415a',
}

const CANVAS = { width: 640, height: 360 } // 渲染画布尺寸

// 三指标测试配置
const CONFIG = {
  timezone: 'UTC',
  [METRIC_ITEMS_KEY]: [
    { name: '每日能耗', unit: 'kWh' },
    { name: '每日达标率', unit: '%' },
    { name: '每日产量', unit: 't' },
  ],
}

/**
 * 将时间戳与读数二元组转换为序列点数组。
 * @param samples 时间戳与数值二元组列表
 */
function pointsOf(...samples: readonly (readonly [number, number])[]) {
  return samples.map(([at, reading]) => ({ t: at, v: reading }))
}

const JAN_5 = Date.UTC(2026, 0, 5) // 示例日期 2026-01-05 UTC
const FEB_11 = Date.UTC(2026, 1, 11) // 示例日期 2026-02-11 UTC
const MAR_3 = Date.UTC(2026, 2, 3) // 示例日期 2026-03-03 UTC

/**
 * 第一张有三天读数；第二张取不到；第三张按传进来的档走。
 * @param third 第三张所在的档
 */
function viewsOf(third: 'ok' | 'pending'): MetricView[] {
  return buildMetricViews({
    config: CONFIG,
    rows: [
      {
        series: 88,
        seriesPoints: pointsOf([JAN_5, 12], [FEB_11, 88], [MAR_3, 45]),
      },
      {},
      {
        series: 30,
        seriesPoints: pointsOf([JAN_5, 30], [MAR_3, 70]),
      },
    ],
    slots: {
      [metricFieldKey(0)]: { state: 'ok' },
      [metricFieldKey(1)]: { state: 'error', message: '表被删了' },
      [metricFieldKey(2)]: { state: third },
    },
  })
}

/**
 * 用真 echarts 把一份 option 渲成 SVG 串。
 * @param config 该节点落库的配置
 * @param views 这一块的全部日历
 */
async function renderSvg(
  config: Record<string, unknown>,
  views: readonly MetricView[],
): Promise<string> {
  const [core, charts, components, renderers] = await Promise.all([
    import('echarts/core'),
    import('echarts/charts'),
    import('echarts/components'),
    import('echarts/renderers'),
  ])
  core.use([
    charts.HeatmapChart,
    components.CalendarComponent,
    components.GridComponent,
    components.TitleComponent,
    components.TooltipComponent,
    components.VisualMapComponent,
    renderers.SVGRenderer,
  ])
  const chart = core.init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    ...CANVAS,
  })
  chart.setOption(buildCalendarOption(config, views, THEME))
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/**
 * 统计 SVG 字符串中的路径图元数量。
 * @param svg 渲染得到的 SVG 字符串
 */
function shapeCount(svg: string): number {
  return svg.split('<path').length - 1
}

/** 验证真实图表渲染中的日历热力视觉元素与标题展示。 */
describe('真 echarts 渲出来的那张图', () => {
  /** 验证失败与等待指标的带后缀标题渲染进 SVG。 */
  it('取不到与等首帧的那两张，名字真的出现在画面上', async () => {
    const svg = await renderSvg(CONFIG, viewsOf('pending'))

    expect(svg).toContain('每日达标率 · %（读取失败）')
    expect(svg).toContain('每日产量 · t（等待读数）')
  })

  /** 验证正常指标与异常指标标题均出现在输出 SVG 中。 */
  it('画得出来的那张也在，三张的标题一条都不少', async () => {
    const svg = await renderSvg(CONFIG, viewsOf('pending'))

    expect(svg).toContain('每日能耗 · kWh')
    expect(svg.split('<text').length - 1).toBeGreaterThan(3)
  })

  /** 验证无读数指标保留底格且有数据后图元数量增加。 */
  it('没读数的那几张日历框照建，格子一个不画', async () => {
    const blank = await renderSvg(CONFIG, viewsOf('pending'))
    const drawn = await renderSvg(CONFIG, viewsOf('ok'))

    expect(shapeCount(drawn)).toBeGreaterThan(shapeCount(blank))
    expect(shapeCount(blank)).toBeGreaterThan(100)
  })

  /** 验证月份标签按固定中文数组渲染。 */
  it('月名按写死的那份数组画，不跟着 runner 的 locale 变', async () => {
    const svg = await renderSvg(CONFIG, viewsOf('ok'))

    expect(svg).toContain('1月')
    expect(svg).not.toContain('Jan')
  })

  /** 验证矩阵布局正常渲染状态标题与年月轴标签。 */
  it('矩阵铺法同样画得出三张的标题与年月轴', async () => {
    const config = { ...CONFIG, chartStyle: 'matrix' }
    const svg = await renderSvg(config, viewsOf('ok'))

    expect(svg).toContain('每日达标率 · %（读取失败）')
    expect(svg).toContain('2026-01')
  })

  /** 验证空视图可渲染为无图元的合法 SVG 画布。 */
  it('一天都没取到时渲得出来，只是一张空画布', async () => {
    const svg = await renderSvg(CONFIG, [])

    expect(svg).toContain('<svg')
    expect(shapeCount(svg)).toBe(0)
  })
})
