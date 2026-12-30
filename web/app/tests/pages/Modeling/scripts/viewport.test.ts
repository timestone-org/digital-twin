/** @fileoverview 视口坐标换算、以指针为锚缩放、缩放限制、适应视图与节点接点坐标测试。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'

import {
  INITIAL_FIT_MAX_ZOOM,
  READABLE_FIT_ZOOM,
  useCanvasViewport,
} from '@/pages/Modeling/Canvas/scripts/useCanvasViewport'
import { useNodeAnchors } from '@/pages/Modeling/Canvas/scripts/useNodeAnchors'

/**
 * 构造固定位置与尺寸的宿主元素。
 * @param left 宿主元素左边界坐标
 * @param top 宿主元素上边界坐标
 */
function hostAt(left: number, top: number): HTMLElement {
  const element = document.createElement('div')
  element.getBoundingClientRect = () =>
    ({ left, top, width: 800, height: 600 }) as DOMRect
  Object.defineProperties(element, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  })
  return element
}

/**
 * 挂载测试宿主并初始化视口实例。
 * @param host 视口绑定的宿主元素
 */
function setupViewport(host: HTMLElement) {
  let view!: ReturnType<typeof useCanvasViewport>
  const wrapper = mount(
    defineComponent({
      /** 初始化视口组合式状态。 */
      setup() {
        view = useCanvasViewport(ref(host))
        return () => h('div')
      },
    }),
  )
  return { view, wrapper }
}

/** 验证视口坐标换算、缩放行为与适应视图规则。 */
describe('视口', () => {
  /** 验证屏幕坐标按宿主原点、平移与缩放比例换算为画布坐标。 */
  it('屏幕坐标扣掉宿主原点与平移，再除以缩放', () => {
    const { view } = setupViewport(hostAt(100, 50))
    view.pan(20, 10)
    view.viewport.zoom = 2

    expect(view.toCanvas(140, 90)).toEqual({ left: 10, top: 15 })
  })

  /** 验证缩放前后指针所指的画布坐标保持不变。 */
  it('以指针那一点为锚缩放——那一点在画布上的位置放大前后不变', () => {
    const host = hostAt(0, 0)
    const { view } = setupViewport(host)

    const before = view.toCanvas(300, 200)
    view.zoomAt(300, 200, -100)
    const after = view.toCanvas(300, 200)

    expect(view.viewport.zoom).toBeGreaterThan(1)
    expect(after.left).toBeCloseTo(before.left, 6)
    expect(after.top).toBeCloseTo(before.top, 6)
  })

  /** 验证反复放大和缩小时缩放比例始终受上下限约束。 */
  it('缩放有上下限，滚多久都不会缩到 0 或放到没边', () => {
    const { view } = setupViewport(hostAt(0, 0))

    for (let at = 0; at < 200; at += 1) view.zoomAt(0, 0, 100)
    const smallest = view.viewport.zoom
    for (let at = 0; at < 400; at += 1) view.zoomAt(0, 0, -100)

    expect(smallest).toBeGreaterThan(0)
    expect(view.viewport.zoom).toBeLessThan(10)
  })

  /** 验证矩形列表为空时适应视图重置到原点。 */
  it('一个矩形都没有时「适应视图」回到原点，而不是算出 NaN', () => {
    const { view } = setupViewport(hostAt(0, 0))
    view.pan(123, 456)

    view.fit([])

    expect(view.viewport).toEqual({ left: 0, top: 0, zoom: 1 })
  })

  /** 验证设置可读缩放下限时适应视图的对齐与回退行为。 */
  it('带可读下限的适应视图：超宽画布不低于下限且靠左对齐，小画布照常居中', () => {
    const { view } = setupViewport(hostAt(0, 0))
    view.observe()

    view.fit(
      [
        { left: 100, top: 50, width: 240, height: 160 },
        { left: 2600, top: 80, width: 240, height: 160 },
      ],
      { minZoom: READABLE_FIT_ZOOM },
    )

    expect(view.viewport.zoom).toBe(READABLE_FIT_ZOOM)
    expect(view.viewport.left).toBeCloseTo(48 - 100 * READABLE_FIT_ZOOM, 6)
    expect(view.viewport.top).toBeCloseTo(
      300 - (50 + 190 / 2) * READABLE_FIT_ZOOM,
      6,
    )

    view.fit(
      [
        { left: 20, top: 40, width: 200, height: 160 },
        { left: 20, top: 1500, width: 200, height: 160 },
      ],
      { minZoom: READABLE_FIT_ZOOM },
    )
    expect(view.viewport.zoom).toBe(READABLE_FIT_ZOOM)
    expect(view.viewport.top).toBeCloseTo(48 - 40 * READABLE_FIT_ZOOM, 6)

    view.fit([
      { left: 100, top: 50, width: 240, height: 160 },
      { left: 2600, top: 80, width: 240, height: 160 },
    ])
    expect(view.viewport.zoom).toBeLessThan(READABLE_FIT_ZOOM)
  })

  /** 验证指定底部安全留白时适应视图将内容居中于工具栏上方可用区域。 */
  it('指定 bottomInset 时为底部工具栏预留安全留白并将节点上移居中', () => {
    const { view } = setupViewport(hostAt(0, 0))
    view.observe()

    view.fit([{ left: 100, top: 100, width: 200, height: 120 }], {
      bottomInset: 60,
    })

    const centerY = 48 + (600 - 48 - (48 + 60)) / 2
    expect(view.viewport.top).toBeCloseTo(
      centerY - (100 + 120 / 2) * view.viewport.zoom,
      6,
    )
  })

  /** 验证指定最大缩放倍率时单节点适应视图不超过 100%，避免在 720p 下过度放大裁切节点底部。 */
  it('指定 maxZoom 上限时单节点适应视图不超过 100%，未指定时维持手动适应放大行为', () => {
    const { view } = setupViewport(hostAt(0, 0))
    view.observe()

    view.fit([{ left: 100, top: 80, width: 256, height: 160 }], {
      minZoom: READABLE_FIT_ZOOM,
      maxZoom: INITIAL_FIT_MAX_ZOOM,
      bottomInset: 56,
    })
    expect(view.viewport.zoom).toBe(1)

    view.fit([{ left: 100, top: 80, width: 256, height: 160 }], {
      minZoom: READABLE_FIT_ZOOM,
      bottomInset: 56,
    })
    expect(view.viewport.zoom).toBeGreaterThan(1)
  })

  /** 验证视口缩小时未手动平移则自动重适配，已手动平移则保持视口中心锚点。 */
  it('宿主视口缩小后未手动平移时自动重新适应视图，手动平移后按中心补偿位置', () => {
    /** 支持主动派发尺寸变化回调的测试观察器。 */
    class FakeResizeObserver implements ResizeObserver {
      private readonly callback: ResizeObserverCallback
      observe = vi.fn()
      disconnect = vi.fn()
      unobserve = vi.fn()
      /**
       * 捕获宿主尺寸变化回调供测试主动触发。
       * @param callback 尺寸变化回调
       */
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        observers.push(this)
      }
      /** 主动触发一次尺寸变更回调。 */
      trigger(): void {
        this.callback([], this)
      }
    }
    const observers: FakeResizeObserver[] = []
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    try {
      const host = hostAt(0, 0)
      Object.defineProperties(host, {
        clientWidth: { value: 1600, configurable: true },
        clientHeight: { value: 900, configurable: true },
      })
      const { view, wrapper } = setupViewport(host)
      view.observe()

      const rects = [{ left: 0, top: 0, width: 800, height: 260 }]
      view.fit(rects, { minZoom: READABLE_FIT_ZOOM, bottomInset: 56 })
      const topAt1080p = view.viewport.top

      Object.defineProperties(host, {
        clientWidth: { value: 1000, configurable: true },
        clientHeight: { value: 540, configurable: true },
      })
      observers[0]?.trigger()

      expect(view.viewport.top).toBeLessThan(topAt1080p)
      const bottomAt720p = view.viewport.top + 260 * view.viewport.zoom
      expect(bottomAt720p).toBeLessThanOrEqual(540 - 56)

      view.pan(40, -20)
      const manualZoom = view.viewport.zoom
      const manualTop = view.viewport.top
      const manualLeft = view.viewport.left

      Object.defineProperties(host, {
        clientWidth: { value: 1200, configurable: true },
        clientHeight: { value: 640, configurable: true },
      })
      observers[0]?.trigger()

      expect(view.viewport.zoom).toBe(manualZoom)
      expect(view.viewport.left).toBeCloseTo(manualLeft + 100, 6)
      expect(view.viewport.top).toBeCloseTo(manualTop + 50, 6)
      wrapper.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

/**
 * 构造仅含指定输出端口的算子定义。
 * @param outputs 输出端口名称列表
 */
function operator(outputs: string[]): ModelingOperator {
  return {
    code: 'src',
    name: 'src',
    description: '',
    category: 'source',
    spec_version: '1',
    icon: 'workflow',
    inputs: [],
    outputs: outputs.map((name) => ({
      name,
      contract: 'frame',
      label: name,
      is_required: true,
      description: '',
    })),
    config_schema: {},
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: 'json',
  }
}

// 单节点测试图样本
const GRAPH: ModelingGraph = {
  format_version: '1',
  nodes: [
    {
      id: 'n1',
      operator: 'src',
      alias: '',
      position: { left: 50, top: 20 },
      config: {},
    },
  ],
  edges: [],
}

/** 挂载测试宿主并初始化节点接点测量实例。 */
function setupAnchors() {
  let anchors!: ReturnType<typeof useNodeAnchors>
  const wrapper = mount(
    defineComponent({
      /** 初始化节点接点组合式状态。 */
      setup() {
        anchors = useNodeAnchors()
        return () => h('div')
      },
    }),
  )
  return { anchors, wrapper }
}

/** 验证节点接点坐标与外接矩形计算。 */
describe('接点坐标', () => {
  /** 验证未测量节点尺寸时使用兜底尺寸计算接点坐标。 */
  it('没量到尺寸时用兜底值，不给 null 也不给 NaN', () => {
    const { anchors } = setupAnchors()
    const operators = new Map([['src', operator(['out'])]])

    const at = anchors.anchorOf(GRAPH, operators, {
      node: 'n1',
      port: 'out',
      side: 'out',
    })

    expect(at).toEqual({ left: 50 + 256, top: 20 + 80 })
  })

  /** 验证同侧多个接点在节点边上等距排列。 */
  it('同一侧多个接点在边上等距分布', () => {
    const { anchors } = setupAnchors()
    const operators = new Map([['src', operator(['a', 'b', 'c'])]])

    const tops = ['a', 'b', 'c'].map(
      (port) =>
        anchors.anchorOf(GRAPH, operators, { node: 'n1', port, side: 'out' })
          ?.top,
    )

    expect(tops).toEqual([20 + 46, 20 + 92, 20 + 138])
  })

  /** 验证节点不存在时接点坐标返回 null。 */
  it('图里没有这个节点时给 null，而不是画到原点去', () => {
    const { anchors } = setupAnchors()

    const at = anchors.anchorOf(GRAPH, new Map(), {
      node: '不存在',
      port: 'out',
      side: 'out',
    })

    expect(at).toBeNull()
  })

  /** 验证节点外接矩形包含位置与兜底尺寸。 */
  it('外接矩形带上位置与尺寸，「适应视图」照它算', () => {
    const { anchors } = setupAnchors()

    expect(anchors.rectOf(GRAPH, 'n1')).toEqual({
      left: 50,
      top: 20,
      width: 256,
      height: 160,
    })
  })
})

/** 验证观察卡接点测量、解绑清理及参与适应视图矩形集合。 */
it('按缩放前的局部坐标实测标签圆心，计算卡与观察卡均可参与适应视图', () => {
  const { anchors, wrapper } = setupAnchors()
  const chart: ModelingGraph = {
    ...GRAPH,
    observations: [
      {
        id: 'chart',
        kind: 'missing_rate',
        source_node: 'n1',
        source_port: 'out',
        columns: [],
        position: { left: 300, top: 200 },
      },
    ],
  }
  const host = document.createElement('div')
  const label = document.createElement('span')
  label.setAttribute('data-port-name', 'observe')
  label.setAttribute('data-port-side', 'in')
  const dot = document.createElement('i')
  dot.setAttribute('data-port-anchor', '')
  label.append(dot)
  host.append(label)
  vi.spyOn(host, 'offsetWidth', 'get').mockReturnValue(320)
  vi.spyOn(host, 'offsetHeight', 'get').mockReturnValue(180)
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(100, 50, 160, 90),
  )
  vi.spyOn(dot, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(98, 68, 4, 4),
  )
  anchors.bind('chart', host)
  expect(anchors.rectsOf(chart).map((item) => item.id)).toEqual(['n1', 'chart'])
  expect(
    anchors.anchorOf(chart, new Map(), {
      node: 'chart',
      port: 'observe',
      side: 'in',
    }),
  ).toEqual({ left: 300, top: 240 })
  anchors.bind('chart', null)
  expect(anchors.sizes.has('chart')).toBe(false)
  wrapper.unmount()
})
