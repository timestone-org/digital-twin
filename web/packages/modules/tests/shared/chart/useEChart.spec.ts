/**
 * @fileoverview useEChart 组合式函数的实例生命周期、刷新策略、点击联动、尺寸与缩放契约测试。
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
  /**
   * 创建一个模拟图表实例句柄。
   * @param host 图表挂载容器元素
   * @param init 图表初始化参数
   * @param withClear 是否提供 clear 方法
   */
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

/** 获取最近一次创建的模拟图表实例句柄。 */
function lastHandle() {
  const handle = echarts.handles.at(-1)
  if (!handle) throw new Error('还没有建出实例')
  return handle
}

/**
 * 模拟舞台元素的布局宽度与变换后视觉宽度。
 * @param layoutWidth 未变换的布局宽度
 * @param visualWidth 变换后的视觉宽度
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

/**
 * 获取指定实例最近一次 setOption 调用的合并选项参数。
 * @param handle 目标图表实例句柄
 */
function lastUpdate(handle = lastHandle()): unknown {
  return handle.setOption.mock.calls.at(-1)?.[1]
}

/** 测试宿主组件可注入的图表钩子集合。 */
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
  /**
   * 绑定容器引用并初始化 useEChart 钩子。
   * @param props 宿主组件属性对象
   */
  setup(props) {
    const rootRef = ref<HTMLElement | null>(null)
    const chartRef = ref<HTMLElement | null>(null)
    /** 构造传入 useEChart 的配置选项。 */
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

/**
 * 挂载测试宿主组件并等待异步任务结算。
 * @param props 传递给宿主组件的初始属性
 */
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

/** 校验图表实例的挂载、重建、空容器与卸载释放行为。 */
describe('挂载与释放', () => {
  /** 验证带静态首帧标记时首帧禁用入场动画。 */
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

  /** 验证挂载后在图区容器上创建实例并执行全量首帧渲染。 */
  it('挂载后在图区元素上建实例并画首帧全量', async () => {
    const wrapper = await mountChart()

    expect(echarts.createChart).toHaveBeenCalledTimes(1)
    expect(echarts.createChart.mock.calls[0]?.[0]).toBe(
      wrapper.get('.canvas').element,
    )
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  /** 验证组件卸载时会释放已创建的图表实例。 */
  it('卸载后释放实例——大屏一开就是几天，留一个就是一次泄漏', async () => {
    const wrapper = await mountChart()
    const handle = lastHandle()

    wrapper.unmount()

    expect(handle.dispose).toHaveBeenCalledTimes(1)
  })

  /** 验证图区容器不存在时不创建图表实例。 */
  it('图区容器缺席时不建实例', async () => {
    const wrapper = await mountChart({ hasChart: false })

    expect(echarts.createChart).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  /** 验证图区容器后续出现时补建实例并完成全量绘制。 */
  it('容器后来才出现也补得上——否则之后的变更全是静默 no-op', async () => {
    const wrapper = await mountChart({ hasChart: false })

    await wrapper.setProps({ hasChart: true })
    await flushPromises()

    expect(echarts.createChart).toHaveBeenCalledTimes(1)
    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  /** 验证图区容器移除时释放已有图表实例。 */
  it('容器消失时释放实例', async () => {
    const wrapper = await mountChart()
    const handle = lastHandle()

    await wrapper.setProps({ hasChart: false })
    await flushPromises()

    expect(handle.dispose).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  /** 验证异步创建完成前已卸载时立即释放返回的实例且不绘图。 */
  it('建实例期间被卸载时，回来的实例当场扔掉', async () => {
    const handle = echarts.newHandle(document.createElement('div'), {})
    /** 触发挂载期间挂起的实例创建 Promise。 */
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

/** 校验图表宿主元素替换期间的错误状态隔离行为。 */
describe('图表宿主置换', () => {
  /** 验证切换新宿主后清除旧宿主的加载失败状态。 */
  it('旧宿主已失败时，新宿主尚未完成初始化也不显示旧错误', async () => {
    echarts.createChart.mockRejectedValueOnce(new Error('旧资源下线'))
    /** 完成新宿主挂起的实例创建 Promise。 */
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

  /** 验证旧宿主迟到的失败不会影响已就绪的新宿主实例与状态。 */
  it('旧宿主迟到的失败不会覆盖新宿主已经完成的首帧', async () => {
    /** 触发旧宿主挂起的失败回调。 */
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

/** 校验图表实例创建失败后的重试行为。 */
describe('建实例失败', () => {
  /** 验证创建失败后下次更新会在原容器上重新尝试创建实例。 */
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

/** 校验配置变更、数据变更、主题变更与空态切换时的图表更新策略。 */
describe('刷新口径', () => {
  /** 验证配置变化触发全量非合并重绘。 */
  it('配置变了全量重建——结构与配色都要重算', async () => {
    const wrapper = await mountChart({ config: { title: '甲' } })

    await wrapper.setProps({ config: { title: '乙' } })

    expect(lastUpdate()).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  /** 验证数据值变化默认仅局部替换 series。 */
  it('值变了只换 series，保住数值过渡动画', async () => {
    const wrapper = await mountChart({ values: { a: 1 } })

    await wrapper.setProps({ values: { a: 2 } })

    expect(lastUpdate()).toEqual({ replaceMerge: ['series'] })

    wrapper.unmount()
  })

  /** 验证可通过 partialMerge 自定义局部替换的顶层键集合。 */
  it('要换的键可以由族指定', async () => {
    const wrapper = await mountChart({
      values: { a: 1 },
      hooks: { partialMerge: ['series', 'xAxis'] },
    })

    await wrapper.setProps({ values: { a: 2 } })

    expect(lastUpdate()).toEqual({ replaceMerge: ['series', 'xAxis'] })

    wrapper.unmount()
  })

  /** 验证 build 回调能正确区分全量与增量更新标志。 */
  it('build 拿得到「这次是不是全量」', async () => {
    const build = vi.fn((full: boolean): ECOption => ({
      series: full ? [] : [{ type: 'line' }],
    }))
    const wrapper = await mountChart({ values: { a: 1 }, hooks: { build } })

    await wrapper.setProps({ values: { a: 2 } })

    expect(build.mock.calls.map((call) => call[0])).toEqual([true, false])

    wrapper.unmount()
  })

  /** 验证主题样式变化触发整图全量重绘。 */
  it('换肤后整图重绘——只换 series 改不掉轴与图例的颜色', async () => {
    const wrapper = await mountChart()
    const handle = lastHandle()
    handle.setOption.mockClear()

    document.body.style.color = 'red'
    await vi.waitFor(() => expect(handle.setOption).toHaveBeenCalled())

    expect(lastUpdate(handle)).toEqual({ notMerge: true })

    wrapper.unmount()
  })

  /** 验证局部更新移除先前已渲染的合并键时自动退回全量更新。 */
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

  /** 验证包含 media 规则的图表在数据更新时自动回退为全量更新。 */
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

  /** 验证进入空态时清空画布并在恢复非空时全量重绘。 */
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

  /** 验证挂载即空态时不执行绘制并在恢复非空后全量首绘。 */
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

  /** 验证实例缺少 clear 方法时通过空配置全量覆盖来清空画布。 */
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

/** 校验图表图元点击到联动事件的上抛与冒泡控制。 */
describe('图元点击', () => {
  /**
   * 构造模拟图元点击回调参数。
   * @param patch 需要覆盖的点击参数字段
   */
  function clickParams(patch: Record<string, unknown> = {}) {
    return {
      name: '甲线',
      seriesName: '功率',
      event: { event: { stopPropagation: vi.fn() } },
      ...patch,
    }
  }

  /** 验证未提供点击回调时不绑定实例点击监听。 */
  it('不传回调就不注册点击', async () => {
    const wrapper = await mountChart()

    expect(lastHandle().onClick).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  /** 验证点击图元时优先以类目名作为联动事件值上抛。 */
  it('点到图元上抛联动事件，值取类目名', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    lastHandle().onClick.mock.calls[0]?.[0](clickParams())

    expect(onItemClick).toHaveBeenCalledWith({ event: 'click', value: '甲线' })

    wrapper.unmount()
  })

  /** 验证缺少类目名时回落为系列名上抛。 */
  it('没有类目名时退回系列名', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    lastHandle().onClick.mock.calls[0]?.[0](clickParams({ name: '' }))

    expect(onItemClick).toHaveBeenCalledWith({ event: 'click', value: '功率' })

    wrapper.unmount()
  })

  /** 验证无法提取有效名称时不上抛联动事件。 */
  it('取不到名字就不上抛——没有规则用得上一个空值', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })

    lastHandle().onClick.mock.calls[0]?.[0](
      clickParams({ name: '', seriesName: '' }),
    )

    expect(onItemClick).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  /** 验证可通过 itemValueOf 自定义点击事件取值逻辑。 */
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

  /** 验证点击图元时会阻止原生事件继续向上冒泡。 */
  it('吞掉这次点击的冒泡——不吞的话「整块可点」会再上抛一个没有值的 click', async () => {
    const onItemClick = vi.fn()
    const wrapper = await mountChart({ hooks: { onItemClick } })
    const params = clickParams()

    lastHandle().onClick.mock.calls[0]?.[0](params)

    expect(params.event.event.stopPropagation).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  /** 验证实例重建后点击监听仍正常生效。 */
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

/** 校验容器尺寸变化时的图表缩放适配与观察者清理。 */
describe('尺寸跟随', () => {
  /** 验证容器尺寸变化触发 resize 且卸载时断开观察者。 */
  it('容器尺寸变了让实例重算，卸载后停止观察', async () => {
    const disconnect = vi.fn()
    const captured: { notify: (() => void) | null } = { notify: null }
    vi.stubGlobal(
      'ResizeObserver',
      class {
        /**
         * 保存尺寸变化回调函数供测试手动触发。
         * @param callback 尺寸变化回调
         */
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

/** 校验舞台缩放变化时的位图分辨率计算与实例重建阈值行为。 */
describe('舞台缩放下的位图分辨率', () => {
  /** 验证小幅缩放保留现有实例而大幅缩放重建实例并更新像素比。 */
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

  /** 验证初始化像素比结合设备像素比与舞台缩放比例。 */
  it('缩放比折进分辨率——不折的话 2 倍舞台上 canvas 只有一半分辨率', async () => {
    vi.stubGlobal('devicePixelRatio', 1.5)
    stubStage(100, 200)

    const wrapper = await mountChart()

    expect(lastHandle().init).toEqual({ devicePixelRatio: 3 })

    wrapper.unmount()
  })

  /** 验证容器布局宽度为零时回落到设备屏幕像素比。 */
  it('元素还没布局时退回屏幕像素比——布局宽是 0，除下去是 Infinity', async () => {
    vi.stubGlobal('devicePixelRatio', 2)
    stubStage(0, 400)

    const wrapper = await mountChart()

    expect(lastHandle().init).toEqual({ devicePixelRatio: 2 })

    wrapper.unmount()
  })

  /** 验证配置更新时若缩放比变化微小则复用原实例。 */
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

  /** 验证配置更新时若缩放比变化超阈值则重建实例并释放旧实例。 */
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

  /** 验证容器缺席时变更配置不会触发实例创建或绘制。 */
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

  /** 验证实例创建期间配置变更不会重复建实例或提前调用绘图。 */
  it('首帧还没回来就改配置：不重复建实例，也不抢在实例之前画', async () => {
    const handle = echarts.newHandle(document.createElement('div'), {})
    /** 触发挂载期间挂起的实例创建 Promise。 */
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
