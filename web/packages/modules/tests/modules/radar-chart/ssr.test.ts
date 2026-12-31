/**
 * @fileoverview 验证多维雷达在真实图表渲染下的轴名、图例状态说明、异常轴剔除、顶点标签与共用量程表现。
 */
import { describe, expect, it } from 'vitest'

import type { ModuleSlotMeta } from '@dt/contracts'

import {
  AXIS_ITEMS_KEY,
  AXIS_NOTES,
  axisFieldKey,
  buildAxisViews,
  COMPARE_NOTES,
  type AxisView,
} from '../../../src/modules/radar-chart/axes'
import { buildRadarOption } from '../../../src/modules/radar-chart/option'
import type { ECOption } from '../../../src/shared/chart/echarts'
import type { ChartTheme } from '../../../src/shared/chart/theme'

const WIDTH = 520 // 渲染画布宽度
const HEIGHT = 420 // 渲染画布高度

// 渲染测试用图表主题令牌
const THEME: ChartTheme = {
  palette: ['#3b82f6', '#f59e0b', '#10b981'],
  text: '#111827',
  textMuted: '#6b7280',
  axisLine: '#d1d5db',
  splitLine: '#e5e7eb',
  accent: '#3b82f6',
  idle: '#9ca3af',
  tooltipBg: '#ffffff',
  tooltipBorder: '#d1d5db',
}

/** 返回空色值字符串作为默认变量解析器。 */
function resolve(): string {
  return ''
}

/**
 * 将图表配置渲染为 SVG 字符串。
 * @param option 雷达图渲染配置对象
 */
async function renderToSvg(option: ECOption): Promise<string> {
  const core = await import('echarts/core')
  const charts = await import('echarts/charts')
  const components = await import('echarts/components')
  const renderers = await import('echarts/renderers')
  core.use([
    charts.RadarChart,
    components.RadarComponent,
    components.LegendComponent,
    components.TooltipComponent,
    renderers.SVGRenderer,
  ])
  const chart = core.init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    width: WIDTH,
    height: HEIGHT,
  })
  chart.setOption(option)
  return chart.renderToSVGString()
}

/** 指标轴子槽状态枚举类型。 */
type State = 'ok' | 'pending' | 'error'

// 测试用五维指标配置
const FIVE = [
  { name: '能效', min: 0, max: 100, unit: '分' },
  { name: '达标率', min: 0, max: 100, unit: '分' },
  { name: '健康度', min: 0, max: 100, unit: '分' },
  { name: '清洁度', min: 0, max: 100, unit: '分' },
  { name: '稳定性', min: 0, max: 100, unit: '分' },
]

/**
 * 构建带指定读数与状态的指标轴视图列表。
 * @param config 雷达图配置对象
 * @param own 本组逐轴读数
 * @param opts 对比组读数及各组逐轴状态选项
 */
function viewsOf(
  config: Record<string, unknown>,
  own: readonly unknown[],
  opts: {
    compare?: readonly unknown[]
    states?: readonly State[]
    compareStates?: readonly State[]
  } = {},
): AxisView[] {
  const slots: Record<string, ModuleSlotMeta> = {}
  own.forEach((_, index) => {
    slots[axisFieldKey(index, 'value')] = {
      state: opts.states?.[index] ?? 'ok',
    }
  })
  opts.compare?.forEach((_, index) => {
    slots[axisFieldKey(index, 'compare')] = {
      state: opts.compareStates?.[index] ?? 'ok',
    }
  })
  return buildAxisViews({
    config,
    rows: own.map((value, index) => ({
      value,
      compare: opts.compare?.[index],
    })),
    slots,
  })
}

/**
 * 提取渲染结果中各组数据折线的顶点属性列表。
 * @param svg 渲染得到的 SVG 字符串
 */
function shapes(svg: string): string[] {
  return (svg.match(/<polyline[^>]*ecmeta_ssr_type="chart"[^>]*>/g) ?? []).map(
    (tag) => /points="([^"]*)"/.exec(tag)?.[1] ?? '',
  )
}

/**
 * 根据配置与视图生成 SVG 渲染结果。
 * @param config 雷达图配置对象
 * @param views 指标轴视图列表
 */
async function svgOf(
  config: Record<string, unknown>,
  views: readonly AxisView[],
): Promise<string> {
  return renderToSvg(buildRadarOption(config, views, THEME, resolve))
}

const BASE = { [AXIS_ITEMS_KEY]: FIVE, showLegend: true, precision: 0 } // 基础五维雷达测试配置

/** 多维雷达真实渲染契约测试。 */
describe('真 echarts 画得出来', () => {
  /** 校验正常五维数据下轴名、图例名与双组图形均正确输出。 */
  it('五根轴全好时轴名、两组的图例名与两个形状都在 SVG 里', async () => {
    const views = viewsOf(BASE, [82, 91, 64, 78, 86], {
      compare: [70, 88, 76, 61, 80],
    })
    const svg = await svgOf(BASE, views)

    for (const name of ['能效', '达标率', '健康度', '清洁度', '稳定性']) {
      expect(svg).toContain(name)
    }
    expect(svg).toContain('本组')
    expect(svg).toContain('对比组')
    expect(shapes(svg).length).toBe(2)
  })

  /** 校验异常轴名称及原因在图例中正确渲染。 */
  it('画不出来的那几根轴的名字与原因真的出现在图例里', async () => {
    const views = viewsOf(BASE, [82, 91, 64, 78, 86], {
      states: ['ok', 'error', 'pending', 'ok', 'ok'],
    })
    const svg = await svgOf(BASE, views)

    expect(svg).toContain(`达标率（${AXIS_NOTES.error}）`)
    expect(svg).toContain(`健康度（${AXIS_NOTES.pending}）`)
    expect(svg).toContain('本组')
  })

  /** 校验对比组异常时图例显示原因且仅绘制本组图形。 */
  it('对比组画不全时那条带原因的图例名也真的画得出来', async () => {
    const views = viewsOf(BASE, [82, 91, 64, 78, 86], {
      compare: [70, 88, 76, 61, 80],
      compareStates: ['error', 'ok', 'ok', 'ok', 'ok'],
    })
    const svg = await svgOf(BASE, views)

    expect(svg).toContain(`对比组（${COMPARE_NOTES.error}）`)
    expect(shapes(svg).length).toBe(1)
  })

  /** 校验异常轴仅出现在图例说明中而不出现在坐标系轴位。 */
  it('被剔掉的那根轴不在轮子上：它的名字只出现在图例里，不出现在轴位上', async () => {
    const good = await svgOf(BASE, viewsOf(BASE, [82, 91, 64, 78, 86]))
    const broken = await svgOf(
      BASE,
      viewsOf(BASE, [82, 91, 64, 78, 86], {
        states: ['ok', 'error', 'ok', 'ok', 'ok'],
      }),
    )

    /**
     * 统计坐标系轴位中独立出现的目标轴名次数。
     * @param raw 渲染得到的 SVG 字符串
     */
    const onWheel = (raw: string): number =>
      (raw.match(/>达标率</g) ?? []).length

    expect(onWheel(good)).toBe(1)
    expect(onWheel(broken)).toBe(0)
    expect(broken).toContain(`达标率（${AXIS_NOTES.error}）`)
  })

  /** 校验剔除异常轴后的图形区别于将该维度置零的图形。 */
  it('剔掉一根轴的形状与「把那一维喂成 0」画出来的形状不是同一个', async () => {
    const dropped = await svgOf(
      BASE,
      viewsOf(BASE, [82, 91, 64, 78, 86], {
        states: ['ok', 'ok', 'error', 'ok', 'ok'],
      }),
    )
    const zeroed = await svgOf(BASE, viewsOf(BASE, [82, 91, 0, 78, 86]))

    expect(shapes(dropped)[0]).not.toBe(shapes(zeroed)[0])
  })

  /** 校验有效轴不足三根时不输出图形与轴名。 */
  it('画得出来的轴不足三根时一张图都不画，空态文案因此不会压在一条线段上', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 0, max: 100 },
        { name: '达标率', min: 0, max: 100 },
      ],
      showLegend: true,
    }
    const svg = await svgOf(config, viewsOf(config, [82, 91]))

    expect(shapes(svg)).toEqual([])
    expect(svg).not.toContain('能效')
  })

  /** 校验开启顶点标签时各轴读数文本均成功渲染。 */
  it('开了顶点标签时逐轴读数真的画在图元旁边', async () => {
    const config = { ...BASE, showValueLabel: true }
    const svg = await svgOf(config, viewsOf(config, [82, 91, 64, 78, 86]))

    for (const text of ['82分', '91分', '64分', '78分', '86分']) {
      expect(svg).toContain(text)
    }
  })

  /** 校验超出量程的读数绘制顶点钳制到最大量程边界。 */
  it('超出量程的读数被夹在最外圈之内，不会画到轴名上去', async () => {
    const inside = await svgOf(BASE, viewsOf(BASE, [100, 91, 64, 78, 86]))
    const over = await svgOf(BASE, viewsOf(BASE, [400, 91, 64, 78, 86]))

    expect(shapes(over)[0]).toBe(shapes(inside)[0])
  })

  /** 校验两组相同比例读数在共用量程下绘制形状一致。 */
  it('两组共用一套逐轴量程：同一个数在两组里落在同一个半径上', async () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: 'A', min: 0, max: 100 },
        { name: 'B', min: 0, max: 1000 },
        { name: 'C', min: 0, max: 10 },
      ],
      showLegend: true,
    }
    const svg = await svgOf(
      config,
      viewsOf(config, [50, 500, 5], { compare: [50, 500, 5] }),
    )
    const drawn = shapes(svg)

    expect(drawn.length).toBe(2)
    expect(drawn[0]).toBe(drawn[1])
  })
})
