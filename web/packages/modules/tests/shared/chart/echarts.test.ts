/** @fileoverview 验证 ECharts 装配点的模块注册、单例初始化、实例方法透传与失败重试契约。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createChart } from '../../../src/shared/chart/echarts'

const echarts = vi.hoisted(() => {
  const setOption = vi.fn()
  const clear = vi.fn()
  const on = vi.fn()
  const resize = vi.fn()
  const dispose = vi.fn()
  return {
    use: vi.fn((modules: readonly unknown[]) => modules),
    init: vi.fn((host: HTMLElement, theme?: unknown, init?: unknown) => ({
      host,
      theme,
      init,
      setOption,
      clear,
      on,
      resize,
      dispose,
    })),
    setOption,
    clear,
    on,
    resize,
    dispose,
  }
})

vi.mock('echarts/core', () => ({ use: echarts.use, init: echarts.init }))
vi.mock('echarts/charts', () => ({
  BarChart: 'BarChart',
  BoxplotChart: 'BoxplotChart',
  CandlestickChart: 'CandlestickChart',
  EffectScatterChart: 'EffectScatterChart',
  FunnelChart: 'FunnelChart',
  GaugeChart: 'GaugeChart',
  GraphChart: 'GraphChart',
  HeatmapChart: 'HeatmapChart',
  LineChart: 'LineChart',
  PictorialBarChart: 'PictorialBarChart',
  PieChart: 'PieChart',
  RadarChart: 'RadarChart',
  SankeyChart: 'SankeyChart',
  ScatterChart: 'ScatterChart',
  SunburstChart: 'SunburstChart',
  TreeChart: 'TreeChart',
  TreemapChart: 'TreemapChart',
}))
vi.mock('echarts/components', () => ({
  CalendarComponent: 'CalendarComponent',
  DataZoomComponent: 'DataZoomComponent',
  GridComponent: 'GridComponent',
  LegendComponent: 'LegendComponent',
  MarkLineComponent: 'MarkLineComponent',
  PolarComponent: 'PolarComponent',
  RadarComponent: 'RadarComponent',
  TitleComponent: 'TitleComponent',
  TooltipComponent: 'TooltipComponent',
  VisualMapComponent: 'VisualMapComponent',
}))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: 'CanvasRenderer' }))

// 预期注册的 ECharts 模块清单
const REGISTERED = [
  'BarChart',
  'BoxplotChart',
  'CandlestickChart',
  'EffectScatterChart',
  'FunnelChart',
  'GaugeChart',
  'GraphChart',
  'HeatmapChart',
  'LineChart',
  'PictorialBarChart',
  'PieChart',
  'RadarChart',
  'SankeyChart',
  'ScatterChart',
  'SunburstChart',
  'TreeChart',
  'TreemapChart',
  'CalendarComponent',
  'DataZoomComponent',
  'GridComponent',
  'LegendComponent',
  'MarkLineComponent',
  'PolarComponent',
  'RadarComponent',
  'TitleComponent',
  'TooltipComponent',
  'VisualMapComponent',
  'CanvasRenderer',
]

beforeEach(() => {
  echarts.use.mockClear()
  echarts.init.mockClear()
  echarts.setOption.mockClear()
  echarts.clear.mockClear()
  echarts.on.mockClear()
})

/** 验证图表创建与实例方法透传契约。 */
describe('createChart', () => {
  /** 验证注册模块清单完整且顺序一致。 */
  it('注册清单逐项对齐——漏一项的症状是运行时静默不渲染', async () => {
    await createChart(document.createElement('div'))

    expect(echarts.use).toHaveBeenCalledTimes(1)
    expect(echarts.use.mock.calls[0]?.[0]).toEqual(REGISTERED)
  })

  /** 验证多次建图仅注册一次模块但各自创建实例。 */
  it('多次建图只注册一次，实例逐个新建', async () => {
    const first = document.createElement('div')
    const second = document.createElement('div')

    await createChart(first)
    await createChart(second)

    expect(echarts.use).not.toHaveBeenCalled()
    expect(echarts.init).toHaveBeenCalledTimes(2)
    expect(echarts.init.mock.calls[0]?.[0]).toBe(first)
    expect(echarts.init.mock.calls[1]?.[0]).toBe(second)
  })

  /** 验证分辨率倍率选项原样透传给初始化调用。 */
  it('分辨率倍率原样透给 init——echarts 只在这一刻读它', async () => {
    const host = document.createElement('div')

    await createChart(host, { devicePixelRatio: 2.5 })

    expect(echarts.init).toHaveBeenCalledWith(host, undefined, {
      devicePixelRatio: 2.5,
    })
  })

  /** 验证未传初始化选项时传递空对象。 */
  it('不给口径就一项都不摆布，走 echarts 自己的默认值', async () => {
    const host = document.createElement('div')

    await createChart(host)

    expect(echarts.init).toHaveBeenCalledWith(host, undefined, {})
  })

  /** 验证 setOption 参数原样透传给图表实例。 */
  it('setOption 把口径原样交给实例', async () => {
    const handle = await createChart(document.createElement('div'))

    handle.setOption({ series: [] }, { notMerge: true })

    expect(echarts.setOption).toHaveBeenCalledWith(
      { series: [] },
      { notMerge: true },
    )
  })

  /** 验证 onClick 注册 click 事件监听。 */
  it('onClick 注册的是 click 事件', async () => {
    const handle = await createChart(document.createElement('div'))
    const handler = vi.fn()

    handle.onClick(handler)

    expect(echarts.on).toHaveBeenCalledWith('click', handler)
  })

  /** 验证 resize、clear 与 dispose 直接调用底层实例方法。 */
  it('resize、clear 与 dispose 直接透到实例上', async () => {
    const handle = await createChart(document.createElement('div'))

    handle.resize()
    handle.clear?.()
    handle.dispose()

    expect(echarts.resize).toHaveBeenCalledTimes(1)
    expect(echarts.clear).toHaveBeenCalledTimes(1)
    expect(echarts.dispose).toHaveBeenCalledTimes(1)
  })
})

/** 验证图表模块装配失败后的恢复能力。 */
describe('装配失败', () => {
  /** 验证模块注册失败不缓存且下次建图可重新装配。 */
  it('注册失败不缓存，下一次建图重新装配', async () => {
    vi.resetModules()
    const fresh = await import('../../../src/shared/chart/echarts')
    echarts.use.mockImplementationOnce(() => {
      throw new Error('chunk 拉不下来')
    })

    await expect(
      fresh.createChart(document.createElement('div')),
    ).rejects.toThrow('chunk 拉不下来')
    await expect(
      fresh.createChart(document.createElement('div')),
    ).resolves.toBeDefined()
    expect(echarts.use).toHaveBeenCalledTimes(2)
  })
})
