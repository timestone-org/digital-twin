/** @fileoverview 验证图表装配点的单次注册、实例接口封装、全量更新选项与失败重试契约。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createChart } from '../../../src/shared/chart/echarts'
import { buildLineOption } from '../../../src/shared/chart/lineOption'

const echarts = vi.hoisted(() => {
  const setOption = vi.fn((option: unknown, opts: unknown) => [option, opts])
  const resize = vi.fn()
  const dispose = vi.fn()
  return {
    use: vi.fn((modules: readonly unknown[]) => modules),
    init: vi.fn((host: HTMLElement) => ({ host, setOption, resize, dispose })),
    setOption,
    resize,
    dispose,
  }
})

vi.mock('echarts/core', () => ({ use: echarts.use, init: echarts.init }))
vi.mock('echarts/charts', () => ({ LineChart: 'LineChart' }))
vi.mock('echarts/components', () => ({
  GridComponent: 'GridComponent',
  LegendComponent: 'LegendComponent',
  TooltipComponent: 'TooltipComponent',
}))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: 'CanvasRenderer' }))

beforeEach(() => {
  echarts.use.mockClear()
  echarts.init.mockClear()
  echarts.setOption.mockClear()
})

/** 验证 createChart 的模块注册、配置更新、实例方法转发与异常重试行为。 */
describe('createChart', () => {
  /** 验证仅注册所需图表与组件且重复建图只注册一次。 */
  it('只注册用得到的图表与组件，且多次建图只注册一次', async () => {
    vi.resetModules()
    const fresh = await import('../../../src/shared/chart/echarts')
    const first = document.createElement('div')
    const second = document.createElement('div')
    await fresh.createChart(first)
    await fresh.createChart(second)
    expect(echarts.use).toHaveBeenCalledTimes(1)
    expect(echarts.use.mock.calls[0]?.[0]).toEqual([
      'LineChart',
      'GridComponent',
      'LegendComponent',
      'TooltipComponent',
      'CanvasRenderer',
    ])
    expect(echarts.init).toHaveBeenCalledTimes(2)
    expect(echarts.init.mock.calls[0]?.[0]).toBe(first)
  })

  /** 验证更新配置时始终传入 notMerge 全量覆盖选项。 */
  it('setOption 一律 notMerge——不这么给，被移掉的系列会留在图上继续画', async () => {
    const handle = await createChart(document.createElement('div'))
    const option = buildLineOption([])
    handle.setOption(option)
    expect(echarts.setOption).toHaveBeenCalledWith(option, { notMerge: true })
  })

  /** 验证 resize 与 dispose 调用直接转发至底层图表实例。 */
  it('resize 与 dispose 直接透到实例上', async () => {
    const handle = await createChart(document.createElement('div'))
    handle.resize()
    handle.dispose()
    expect(echarts.resize).toHaveBeenCalledTimes(1)
    expect(echarts.dispose).toHaveBeenCalledTimes(1)
  })

  /** 验证首次加载失败后不缓存拒绝态且后续调用可恢复成功。 */
  it('首次加载失败时不永久缓存拒绝态，后续调用可重试成功', async () => {
    vi.resetModules()
    echarts.use.mockImplementationOnce(() => {
      throw new Error('transient chunk error')
    })
    const fresh = await import('../../../src/shared/chart/echarts')
    const host = document.createElement('div')
    await expect(fresh.createChart(host)).rejects.toThrow(
      'transient chunk error',
    )
    const handle = await fresh.createChart(host)
    expect(echarts.use).toHaveBeenCalledTimes(2)
    expect(echarts.init).toHaveBeenCalledWith(host)
    handle.dispose()
  })
})
