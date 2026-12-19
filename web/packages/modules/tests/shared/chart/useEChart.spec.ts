/**
 * @fileoverview 守图表挂载的生命周期：结构变全量重建、值变只换 series、换肤整图重绘、
 * 容器出现/消失跟着建与放（不泄漏实例）、点击上抛的是联动契约里的那个事件，
 * 以及舞台缩放折进位图分辨率后按阈值重建。
 * ⚠ 打桩打在装配点 `shared/chart/echarts` 上，不 mock echarts 包本身。
 */
import type { InteractionEvent } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref, type PropType } from 'vue'

import type { ChartInit, ECOption } from '../../../src/shared/chart/echarts'
import {
  useEChart,
  type UseEChartOptions,
} from '../../../src/shared/chart/useEChart'

const echarts = vi.hoisted(() => {
  const newHandle = (host: HTMLElement, init: ChartInit, withClear = true) => ({
    host,
    init,
    setOption: vi.fn((option: unknown, update: unknown) => [option, update]),
    ...(withClear ? { clear: vi.fn() } : {}),
    onClick: vi.fn((handler: (params: unknown) => void) => handler),
    resize: vi.fn(),
    dispose: vi.fn(),
  })
  const handles: ReturnType<typeof newHandle>[] = []
  const createChart = vi.fn((host: HTMLElement, init: ChartInit = {}) => {
    const handle = newHandle(host, init)
    handles.push(handle)
    return Promise.resolve(handle)
  })
  return { createChart, handles, newHandle }
})

vi.mock('../../../src/shared/chart/echarts', () => ({
  createChart: echarts.createChart,
}))

/** 最近一次建出来的实例；一个都没有就是没建。 */
function lastHandle() {
  const handle = echarts.handles.at(-1)
  if (!handle) throw new Error('还没有建出实例')
  return handle
}

/**
 * 摆一个舞台：布局宽是未变换的，视觉宽含祖先 transform，两者一比就是缩放比。
 * ⚠ happy-dom 这两样都量不出真东西，只能自己摆；散场靠 `restoreAllMocks` 还回去。
 * @param layoutWidth 未变换的布局宽
 * @param visualWidth 累积 transform 之后的视觉宽
 */
function stubStage(layoutWidth: number, visualWidth: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(
    layoutWidth,
  )
  return vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue({
      x: 0,
      y: 0,
      width: visualWidth,
      height: 0,
      top: 0,
      right: visualWidth,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    })
}

/** 最近一次 setOption 的口径。 */
function lastUpdate(handle = lastHandle()): unknown {
  return handle.setOption.mock.calls.at(-1)?.[1]
}

interface ChartHooks {
  build?: (full: boolean) => ECOption
  partialMerge?: string[]
  valuesDeep?: boolean
  onItemClick?: (event: InteractionEvent) => void
  itemValueOf?: (params: unknown) => string
}

const Host = defineComponent({
  props: {
    config: {
      type: Object as PropType<Record<string, unknown>>,
      default: () => ({}),
    },
    values: {
      type: Object as PropType<Record<string, unknown>>,
      default: () => ({}),
    },
    hasChart: { type: Boolean, default: true },
    hostKey: { type: Number, default: 0 },
    isEmpty: { type: Boolean, default: false },
    useEmpty: { type: Boolean, default: false },
    hooks: { type: Object as PropType<ChartHooks>, default: () => ({}) },
  },
  setup(props) {
    const rootRef = ref<HTMLElement | null>(null)
    const chartRef = ref<HTMLElement | null>(null)
    // 与 ChartShell 一样，钩子只在挂载时读一次
    const options = (): UseEChartOptions => ({
      rootRef,
      chartRef,
      build: props.hooks.build ?? (() => ({ series: [] })),
      watchConfig: () => props.config,
      watchValues: () => props.values,
      ...(props.useEmpty ? { isEmpty: () => props.isEmpty } : {}),
      partialMerge: props.hooks.partialMerge,
      valuesDeep: props.hooks.valuesDeep,
      onItemClick: props.hooks.onItemClick,
      itemValueOf: props.hooks.itemValueOf,
    })
    const { hasLoadError } = useEChart(options())
    return { rootRef, chartRef, hasLoadError }
  },
  template:
    '<div ref="rootRef" :data-load-error="hasLoadError"><div v-if="hasChart" :key="hostKey" ref="chartRef" class="canvas" /></div>',
})

async function mountChart(props: Record<string, unknown> = {}) {
  const wrapper = mount(Host, { props, attachTo: document.body })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  echarts.handles.length = 0
  echarts.createChart.mockClear()
})

afterEach(() => {
  document.body.removeAttribute('style')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('挂载与释放', () => {
  it('静态首帧直接画完已启用入场动画的图表', async () => {
    const wrapper = mount(Host, {
      attrs: { 'data-static-frame': '' },
      props: { hooks: { build: () => ({ animation: true }) } },
      attachTo: document.body,
    })
    try {
      await flushPromises()
      expect(lastHandle().setOption.mock.calls[0]?.[0]).toMatchObject({
        animation: false,
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('挂载后在图区元素上建实例并画首帧全量', async () => {
    const wrapper = await mountChart()

    expect(echarts.createChart).toHaveBeenCalledTimes(1)
    expect(echarts.createChart.mock.calls[0]?.[0]).toBe(
      wrapper.get('.canvas').element,
    )
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  it('卸载后释放实例——大屏一开就是几天，留一个就是一次泄漏', async () => {
    const wrapper = await mountChart()
    const handle = lastHandle()

    wrapper.unmount()

    expect(handle.dispose).toHaveBeenCalledTimes(1)
  })

  it('图区容器缺席时不建实例', async () => {
    const wrapper = await mountChart({ hasChart: false })

    expect(echarts.createChart).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('容器后来才出现也补得上——否则之后的变更全是静默 no-op', async () => {
    const wrapper = await mountChart({ hasChart: false })

    await wrapper.setProps({ hasChart: true })
    await flushPromises()

    expect(echarts.createChart).toHaveBeenCalledTimes(1)
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  it('容器消失时释放实例', async () => {
    const wrapper = await mountChart()
    const handle = lastHandle()

    await wrapper.setProps({ hasChart: false })
    await flushPromises()

    expect(handle.dispose).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('建实例期间被卸载时，回来的实例当场扔掉', async () => {
    const handle = echarts.newHandle(document.createElement('div'), {})
    let settle: () => void = () => {}
    echarts.createChart.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = () => resolve(handle)
        }),
    )

    const wrapper = mount(Host, { attachTo: document.body })
    wrapper.unmount()
    settle()
    await flushPromises()

    expect(handle.dispose).toHaveBeenCalledTimes(1)
    expect(handle.setOption).not.toHaveBeenCalled()
  })
})

describe('图表宿主置换', () => {
  it('旧宿主已失败时，新宿主尚未完成初始化也不显示旧错误', async () => {
    echarts.createChart.mockRejectedValueOnce(new Error('旧资源下线'))
    let finish = () => {}
    echarts.createChart.mockImplementationOnce(
      (el, init = {}) =>
        new Promise((resolve) => {
          finish = () => resolve(echarts.newHandle(el, init))
        }),
    )
    const wrapper = await mountChart()
    try {
      expect(wrapper.attributes('data-load-error')).toBe('true')
      const oldHost = wrapper.get('.canvas').element
      await wrapper.setProps({ hostKey: 1 })
      expect(wrapper.get('.canvas').element).not.toBe(oldHost)
      expect(echarts.createChart).toHaveBeenCalledTimes(2)
      expect(wrapper.attributes('data-load-error')).toBe('false')
    } finally {
      finish()
      await flushPromises()
      wrapper.unmount()
    }
  })

  it('旧宿主迟到的失败不会覆盖新宿主已经完成的首帧', async () => {
    let finish = () => {}
    echarts.createChart.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          finish = () => reject(new Error('旧资源下线'))
        }),
    )
    const wrapper = mount(Host, { attachTo: document.body })
    try {
      await wrapper.setProps({ hostKey: 1 })
      await flushPromises()
      expect(echarts.createChart).toHaveBeenCalledTimes(2)
      const active = lastHandle()
      expect(active.setOption).toHaveBeenCalledTimes(1)
      finish()
      await flushPromises()
      expect(wrapper.attributes('data-load-error')).toBe('false')
      expect(active.dispose).not.toHaveBeenCalled()
      expect(active.setOption).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }
  })
})

describe('建实例失败', () => {
  // ⚠ 失败了不许把容器记成「已绑定」：否则之后同一个容器再也不会重试，图区永久空白
  it('建实例失败后，下一帧刷新在同一个容器上重试', async () => {
    echarts.createChart.mockImplementationOnce(() =>
      Promise.reject(new Error('chunk 拉不下来')),
    )
    const wrapper = await mountChart({ values: { a: 1 } })

    expect(echarts.handles).toHaveLength(0)

    await wrapper.setProps({ values: { a: 2 } })
    await flushPromises()

    expect(echarts.createChart).toHaveBeenCalledTimes(2)
    expect(echarts.createChart.mock.calls[1]?.[0]).toBe(
      wrapper.get('.canvas').element,
    )
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })
})

describe('刷新口径', () => {
  it('配置变了全量重建——结构与配色都要重算', async () => {
    const wrapper = await mountChart({ config: { title: '甲' } })

    await wrapper.setProps({ config: { title: '乙' } })

    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  it('值变了只换 series，保住数值过渡动画', async () => {
    const wrapper = await mountChart({ values: { a: 1 } })

    await wrapper.setProps({ values: { a: 2 } })

    expect(lastUpdate()).toEqual({ replaceMerge: ['series'] })

    wrapper.unmount()
  })

  it('要换的键可以由族指定', async () => {
    const wrapper = await mountChart({
      values: { a: 1 },
      hooks: { partialMerge: ['series', 'xAxis'] },
    })

    await wrapper.setProps({ values: { a: 2 } })

    expect(lastUpdate()).toEqual({ replaceMerge: ['series', 'xAxis'] })

    wrapper.unmount()
  })

  it('build 拿得到「这次是不是全量」', async () => {
    const build = vi.fn((full: boolean): ECOption => ({
      series: full ? [] : [{ type: 'line' }],
    }))
    const wrapper = await mountChart({ values: { a: 1 }, hooks: { build } })

    await wrapper.setProps({ values: { a: 2 } })

    expect(build.mock.calls.map((call) => call[0])).toEqual([true, false])

    wrapper.unmount()
  })

  it('换肤后整图重绘——只换 series 改不掉轴与图例的颜色', async () => {
    const wrapper = await mountChart()
    const handle = lastHandle()
    handle.setOption.mockClear()

    document.body.style.color = 'red'
    await vi.waitFor(() => expect(handle.setOption).toHaveBeenCalled())

    expect(lastUpdate(handle)).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  it('局部刷新省略上次已画过的 partialMerge 顶层键时自动切回全量重建', async () => {
    let hasTitle = true
    const build = vi.fn((): ECOption =>
      hasTitle
        ? { title: { text: '40' }, series: [{ type: 'pie' }] }
        : { series: [{ type: 'pie' }] },
    )
    const wrapper = await mountChart({
      values: { a: 1 },
      hooks: { partialMerge: ['series', 'title'], build },
    })
    try {
      hasTitle = false
      await wrapper.setProps({ values: { a: 2 } })
      expect(lastUpdate()).toEqual({ notMerge: true })

      await wrapper.setProps({ values: { a: 3 } })
      expect(lastUpdate()).toEqual({ replaceMerge: ['series', 'title'] })
    } finally {
      wrapper.unmount()
    }
  })

  it('带 media 规则的 option 在值更新时自动回退全量合并，避免 replaceMerge 清空系列', async () => {
    const build = vi.fn((): ECOption => ({
      series: [{ type: 'pie', data: [{ name: 'A', value: 10 }] }],
      media: [{ query: { minWidth: 0 }, option: { series: [{ right: 0 }] } }],
    }))
    const wrapper = await mountChart({
      values: { a: 1 },
      hooks: { partialMerge: ['series', 'legend', 'title'], build },
    })
    try {
      await wrapper.setProps({ values: { a: 2 } })
      expect(lastUpdate()).toEqual({ notMerge: true })
    } finally {
      wrapper.unmount()
    }
  })

  it('进入空态时清空画布，恢复非空时全量重绘', async () => {
    const wrapper = await mountChart({
      useEmpty: true,
      isEmpty: false,
      values: { a: 1 },
    })
    try {
      const handle = lastHandle()
      expect(handle.setOption).toHaveBeenCalledTimes(1)

      await wrapper.setProps({ isEmpty: true, values: { a: 2 } })
      expect(handle.clear).toHaveBeenCalledTimes(1)
      expect(handle.setOption).toHaveBeenCalledTimes(1)

      await wrapper.setProps({ isEmpty: false, values: { a: 3 } })
      expect(handle.setOption).toHaveBeenCalledTimes(2)
      expect(lastUpdate(handle)).toEqual({ notMerge: true })
    } finally {
      wrapper.unmount()
    }
  })

  it('挂载即空态时不画旧帧，非空后全量首绘', async () => {
    const wrapper = await mountChart({ useEmpty: true, isEmpty: true })
    try {
      const handle = lastHandle()
      expect(handle.clear).toHaveBeenCalledTimes(1)
      expect(handle.setOption).not.toHaveBeenCalled()

      await wrapper.setProps({ isEmpty: false })
      expect(handle.setOption).toHaveBeenCalledTimes(1)
      expect(lastUpdate(handle)).toEqual({ notMerge: true })
    } finally {
      wrapper.unmount()
    }
  })

  it('实例替身未实现 clear 时，空态退回空 option 全量清空', async () => {
    const bare = echarts.newHandle(document.createElement('div'), {}, false)
    echarts.createChart.mockResolvedValueOnce(bare)
    const wrapper = await mountChart({ useEmpty: true, isEmpty: false })
    try {
      await wrapper.setProps({ isEmpty: true })
      expect(bare.setOption).toHaveBeenLastCalledWith({}, { notMerge: true })
    } finally {
      wrapper.unmount()
    }
  })
})

describe('图元点击', () => {
  /** 造一次 echarts 的点击回调入参。 */
  function clickParams(patch: Record<string, unknown> = {}) {
    return {
      name: '甲线',
      seriesName: '功率',
      event: { event: { stopPropagation: vi.fn() } },
      ...patch,
    }
  }

  it('不传回调就不注册点击', async () => {
    const wrapper = await mountChart()

    expect(lastHandle().onClick).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('点到图元上抛联动事件，值取类目名', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    lastHandle().onClick.mock.calls[0]?.[0](clickParams())

    expect(onItemClick).toHaveBeenCalledWith({ event: 'click', value: '甲线' })

    wrapper.unmount()
  })

  it('没有类目名时退回系列名', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    lastHandle().onClick.mock.calls[0]?.[0](clickParams({ name: '' }))

    expect(onItemClick).toHaveBeenCalledWith({ event: 'click', value: '功率' })

    wrapper.unmount()
  })

  it('取不到名字就不上抛——没有规则用得上一个空值', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    lastHandle().onClick.mock.calls[0]?.[0](
      clickParams({ name: '', seriesName: '' }),
    )

    expect(onItemClick).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('取值口径可由族覆盖', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({
      hooks: { onItemClick, itemValueOf: () => '自定义' },
    })

    lastHandle().onClick.mock.calls[0]?.[0](clickParams())

    expect(onItemClick).toHaveBeenCalledWith({
      event: 'click',
      value: '自定义',
    })

    wrapper.unmount()
  })

  it('吞掉这次点击的冒泡——不吞的话「整块可点」会再上抛一个没有值的 click', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })
    const params = clickParams()

    lastHandle().onClick.mock.calls[0]?.[0](params)

    expect(params.event.event.stopPropagation).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('实例重建后点击照样接得上', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    await wrapper.setProps({ hasChart: false })
    await wrapper.setProps({ hasChart: true })
    await flushPromises()
    lastHandle().onClick.mock.calls[0]?.[0](clickParams())

    expect(onItemClick).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})

describe('尺寸跟随', () => {
  // happy-dom 自带的 ResizeObserver 永远不会触发，这里换成 spy 是为了拿到回调
  // 与断言 disconnect，不是为了「让它不报错」。
  it('容器尺寸变了让实例重算，卸载后停止观察', async () => {
    const disconnect = vi.fn()
    const captured: { notify: (() => void) | null } = { notify: null }
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          captured.notify = callback
        }
        observe = vi.fn()
        unobserve = vi.fn()
        disconnect = disconnect
      },
    )

    const wrapper = await mountChart()
    captured.notify?.()

    expect(lastHandle().resize).toHaveBeenCalledTimes(1)

    wrapper.unmount()

    expect(disconnect).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})

describe('舞台缩放下的位图分辨率', () => {
  it('短距缩放保持现有图，明显缩放重建位图', async () => {
    stubStage(100, 100)
    const wrapper = await mountChart()
    const first = lastHandle()
    try {
      const measure = stubStage(100, 110)
      document.body.style.transform = 'scale(1.1)'
      await vi.waitFor(() => expect(measure).toHaveBeenCalled())
      expect(echarts.createChart).toHaveBeenCalledTimes(1)
      expect(first.setOption).toHaveBeenCalledTimes(1)

      stubStage(100, 140)
      document.body.style.transform = 'scale(1.4)'
      await vi.waitFor(() =>
        expect(echarts.createChart).toHaveBeenCalledTimes(2),
      )
      expect(lastHandle().init).toEqual({ devicePixelRatio: 140 / 100 })
      expect(first.dispose).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('缩放比折进分辨率——不折的话 2 倍舞台上 canvas 只有一半分辨率', async () => {
    vi.stubGlobal('devicePixelRatio', 1.5)
    stubStage(100, 200)

    const wrapper = await mountChart()

    expect(lastHandle().init).toEqual({ devicePixelRatio: 3 })

    wrapper.unmount()
  })

  it('元素还没布局时退回屏幕像素比——布局宽是 0，除下去是 Infinity', async () => {
    vi.stubGlobal('devicePixelRatio', 2)
    stubStage(0, 400)

    const wrapper = await mountChart()

    expect(lastHandle().init).toEqual({ devicePixelRatio: 2 })

    wrapper.unmount()
  })

  it('缩放比只挪了一点不重建——编辑器逐格缩放不该每步扔掉实例', async () => {
    stubStage(100, 100)
    const wrapper = await mountChart({ config: { title: '甲' } })

    stubStage(100, 110)
    await wrapper.setProps({ config: { title: '乙' } })
    await flushPromises()

    expect(echarts.createChart).toHaveBeenCalledTimes(1)
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  it('缩放比偏大了连实例一起重建——位图分辨率只在 init 时读', async () => {
    stubStage(100, 100)
    const wrapper = await mountChart({ config: { title: '甲' } })
    const first = lastHandle()

    stubStage(100, 140)
    await wrapper.setProps({ config: { title: '乙' } })
    await flushPromises()

    expect(echarts.createChart).toHaveBeenCalledTimes(2)
    expect(lastHandle().init).toEqual({ devicePixelRatio: 140 / 100 })
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  it('容器缺席时改配置既不建实例也不画帧', async () => {
    const wrapper = await mountChart({
      hasChart: false,
      config: { title: '甲' },
    })

    await wrapper.setProps({ config: { title: '乙' } })
    await flushPromises()

    expect(echarts.createChart).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('首帧还没回来就改配置：不重复建实例，也不抢在实例之前画', async () => {
    const handle = echarts.newHandle(document.createElement('div'), {})
    let settle: () => void = () => {}
    echarts.createChart.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = () => resolve(handle)
        }),
    )

    const wrapper = mount(Host, {
      props: { config: { title: '甲' } },
      attachTo: document.body,
    })
    await wrapper.setProps({ config: { title: '乙' } })
    settle()
    await flushPromises()

    expect(echarts.createChart).toHaveBeenCalledTimes(1)
    expect(handle.setOption).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})
