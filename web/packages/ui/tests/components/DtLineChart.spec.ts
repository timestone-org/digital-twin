/** @fileoverview DtLineChart 的图表实例生命周期、数据映射与状态展示契约测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DtLineChart from '../../src/components/DtLineChart/DtLineChart.vue'
import type { DtChartOption } from '../../src/shared/chart/lineOption'
import type { DtChartPoint, DtChartSeries } from '../../src/shared/chart/series'

const seam = vi.hoisted(() => {
  const setOption = vi.fn<(option: DtChartOption) => void>()
  const resize = vi.fn()
  const dispose = vi.fn()
  return {
    setOption,
    resize,
    dispose,
    createChart: vi.fn((host: HTMLElement) =>
      Promise.resolve({ host, setOption, resize, dispose }),
    ),
  }
})

vi.mock('../../src/shared/chart/echarts', () => ({
  createChart: seam.createChart,
}))

let notifySize: (() => void) | null = null
let disconnectCount = 0

/** 用于捕获尺寸变更回调与断开计数的 ResizeObserver 替身。 */
class SpyResizeObserver {
  /**
   * 创建监听替身并记录回调。
   * @param callback 尺寸变化时触发的回调函数
   */
  constructor(callback: () => void) {
    notifySize = callback
  }
  /** 占位监听方法。 */
  observe(): void {}
  /** 断开监听并累计调用次数。 */
  disconnect(): void {
    disconnectCount += 1
  }
}

const AT = '2026-08-12T02:55:00.000Z' // 测试数据默认时间戳

/**
 * 构造测试用折线图数据系列。
 * @param key 系列唯一键名
 * @param axis 所属坐标轴分组
 * @param points 系列数据点集合
 */
function series(
  key: string,
  axis: string,
  points: readonly DtChartPoint[] = [[AT, 1]],
): DtChartSeries {
  return { key, name: key.toUpperCase(), unit: '℃', axis, points }
}

/**
 * 读取指定次数的图表配置调用参数。
 * @param index 调用下标
 */
function optionAt(index: number): DtChartOption | undefined {
  return seam.setOption.mock.calls[index]?.[0]
}

beforeEach(() => {
  notifySize = null
  disconnectCount = 0
  vi.stubGlobal('ResizeObserver', SpyResizeObserver)
  seam.createChart.mockClear()
  seam.setOption.mockClear()
  seam.resize.mockClear()
  seam.dispose.mockClear()
})

afterEach(() => {
  document.documentElement.style.removeProperty('--font-family-harmony')
  document.documentElement.style.removeProperty('--text-secondary')
  vi.unstubAllGlobals()
})

/** 验证折线图实例创建、更新、尺寸响应与卸载清理行为。 */
describe('DtLineChart 实例生命周期', () => {
  /** 验证挂载时在宿主元素上仅创建一次图表实例。 */
  it('挂载时在自己的宿主元素上建一次图', async () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [series('t', 'a')] },
    })
    await flushPromises()
    expect(seam.createChart).toHaveBeenCalledTimes(1)
    expect(seam.createChart.mock.calls[0]?.[0]).toBe(
      wrapper.find('.dt-line-chart__canvas').element,
    )
  })

  /** 验证数据变更仅更新图表配置而不重建实例。 */
  it('换数据只 setOption，不重新建图', async () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [series('t', 'a')] },
    })
    await flushPromises()
    await wrapper.setProps({ series: [series('t', 'a'), series('h', 'b')] })
    expect(seam.createChart).toHaveBeenCalledTimes(1)
    expect(seam.setOption).toHaveBeenCalledTimes(2)
    expect(optionAt(1)?.series.map((item) => item.id)).toEqual(['t', 'h'])
  })

  /** 验证卸载时销毁图表实例并断开尺寸监听。 */
  it('卸载时释放实例并断开尺寸监听', async () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [series('t', 'a')] },
    })
    await flushPromises()
    wrapper.unmount()
    expect(seam.dispose).toHaveBeenCalledTimes(1)
    expect(disconnectCount).toBe(1)
  })

  /** 验证宿主尺寸变化会触发图表 resize。 */
  it('尺寸变化转成实例的 resize', async () => {
    mount(DtLineChart, { props: { series: [series('t', 'a')] } })
    await flushPromises()
    notifySize?.()
    expect(seam.resize).toHaveBeenCalledTimes(1)
  })

  /** 验证主题切换会合并批量更新并重建图表配置。 */
  it('换肤后按新 token 重建 option，一批变更只重画一次', async () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    })
    const wrapper = mount(DtLineChart, {
      props: { series: [series('t', 'a')] },
      attachTo: document.body,
    })
    await flushPromises()
    seam.setOption.mockClear()

    document.documentElement.classList.add('theme-light')
    document.documentElement.style.setProperty('--text-secondary', '#000')
    await flushPromises()
    for (const frame of frames.splice(0)) frame(0)

    expect(seam.setOption).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    document.documentElement.classList.remove('theme-light')
    document.documentElement.style.removeProperty('--text-secondary')
  })

  /** 验证卸载后主题变化不再操作已释放的实例。 */
  it('卸载后换肤不再碰已释放的实例', async () => {
    const cancel = vi.fn()
    vi.stubGlobal('requestAnimationFrame', () => 7)
    vi.stubGlobal('cancelAnimationFrame', cancel)
    const wrapper = mount(DtLineChart, {
      props: { series: [series('t', 'a')] },
      attachTo: document.body,
    })
    await flushPromises()
    document.documentElement.style.setProperty('--text-secondary', '#000')
    await flushPromises()
    wrapper.unmount()
    seam.setOption.mockClear()
    document.documentElement.style.removeProperty('--text-secondary')
    await flushPromises()

    expect(cancel).toHaveBeenCalledWith(7)
    expect(seam.setOption).not.toHaveBeenCalled()
  })

  /** 验证异步创建未完成即卸载时会在就绪后立即释放实例。 */
  it('实例还没到手就卸载时，到手即释放——否则它永远没人回收', async () => {
    const wrapper = mount(DtLineChart, { props: { series: [] } })
    wrapper.unmount()
    await flushPromises()
    expect(seam.dispose).toHaveBeenCalledTimes(1)
    expect(seam.setOption).not.toHaveBeenCalled()
  })
})

/** 验证折线图取值映射、空态、加载态与无障碍属性。 */
describe('DtLineChart 取值与状态', () => {
  /** 验证图表配置显式设置鸿蒙字体族。 */
  it('Canvas 文字显式使用鸿蒙字体，不能依赖 DOM 继承', async () => {
    document.documentElement.style.setProperty(
      '--font-family-harmony',
      'HarmonyOS Sans SC, sans-serif',
    )

    mount(DtLineChart, { props: { series: [series('t', 'a')] } })
    await flushPromises()

    expect(optionAt(0)?.textStyle).toEqual({
      fontFamily: 'HarmonyOS Sans SC, sans-serif',
    })
  })

  /** 验证空值数据点作为断档处理且不跨点连线。 */
  it('null 传成断档而不是 0，且不连线', async () => {
    mount(DtLineChart, {
      props: {
        series: [
          series('t', 'a', [
            [AT, 21.5],
            ['2026-08-12T02:56:00.000Z', null],
          ]),
        ],
      },
    })
    await flushPromises()
    expect(optionAt(0)?.series[0]?.connectNulls).toBe(false)
    expect(optionAt(0)?.series[0]?.data.map(([, value]) => value)).toEqual([
      21.5,
      null,
    ])
  })

  /** 验证不同分组的系列分配至独立的纵坐标轴。 */
  it('分组不同的系列分到不同的 Y 轴', async () => {
    mount(DtLineChart, {
      props: { series: [series('t', 'temperature'), series('h', 'humidity')] },
    })
    await flushPromises()
    expect(optionAt(0)?.yAxis).toHaveLength(2)
    expect(optionAt(0)?.series.map((item) => item.yAxisIndex)).toEqual([0, 1])
  })

  /** 验证无系列数据时渲染空态且配置系列为空。 */
  it('一条系列都没有时出空态，option 里的系列也是空的', async () => {
    const wrapper = mount(DtLineChart, { props: { series: [] } })
    await flushPromises()
    expect(wrapper.find('.dt-empty').exists()).toBe(true)
    expect(optionAt(0)?.series).toEqual([])
  })

  /** 验证加载状态覆盖空态显示加载指示。 */
  it('加载中盖加载态，且不同时显示空态', async () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [], loading: true },
    })
    await flushPromises()
    expect(wrapper.find('.dt-spinner').exists()).toBe(true)
    expect(wrapper.find('.dt-empty').exists()).toBe(false)
  })

  /** 验证有数据且非加载时不显示遮罩层。 */
  it('有数据且不在加载时两层遮罩都不出现', async () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [series('t', 'a')] },
    })
    await flushPromises()
    expect(wrapper.find('.dt-line-chart__veil').exists()).toBe(false)
  })

  /** 验证高度属性应用到根节点样式。 */
  it('高度按 prop 落到根节点上', () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [], height: '480px' },
    })
    expect(wrapper.find('.dt-line-chart').attributes('style')).toContain(
      'height: 480px',
    )
  })

  /** 验证画布具备图片语义角色与可访问名称。 */
  it('画布有可访问名称，读屏不会读成一块空白', () => {
    const wrapper = mount(DtLineChart, {
      props: { series: [], ariaLabel: '车间温湿度趋势' },
    })
    const canvas = wrapper.find('.dt-line-chart__canvas')
    expect(canvas.attributes('role')).toBe('img')
    expect(canvas.attributes('aria-label')).toBe('车间温湿度趋势')
  })
})
