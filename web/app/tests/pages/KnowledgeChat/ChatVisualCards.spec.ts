/** @fileoverview 校验流程图卡片、数据图表卡片与回复内嵌流程图的渲染、交互与卸载清理契约。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mermaidMocks = vi.hoisted(() => ({
  renderMermaidSvg: vi.fn(),
}))

const echartsMocks = vi.hoisted(() => {
  const instance = {
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    getDataURL: vi.fn(() => 'data:image/png;base64,AAA'),
  }
  return {
    instance,
    init: vi.fn(() => instance),
  }
})

const observerDisconnect = vi.fn()
const observerObserve = vi.fn()

vi.mock('@/features/knowledgeChat/mermaidRender', () => ({
  renderMermaidSvg: mermaidMocks.renderMermaidSvg,
}))

vi.mock('echarts', () => ({
  init: echartsMocks.init,
}))

import { DtModal } from '@dt/ui'
import AiReplyBody from '@/components/ai/AiReplyBody.vue'
import ChatChartCard from '@/pages/KnowledgeChat/components/ChatChartCard.vue'
import ChatDiagramCard from '@/pages/KnowledgeChat/components/ChatDiagramCard.vue'

beforeEach(() => {
  mermaidMocks.renderMermaidSvg.mockReset()
  echartsMocks.init.mockClear()
  echartsMocks.instance.setOption.mockClear()
  echartsMocks.instance.resize.mockClear()
  echartsMocks.instance.dispose.mockClear()
  echartsMocks.instance.getDataURL.mockClear()
  observerDisconnect.mockClear()
  observerObserve.mockClear()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = observerObserve
      disconnect = observerDisconnect
      unobserve = vi.fn()
    },
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 验证流程图卡片的渲染与交互控制契约。 */
describe('ChatDiagramCard', () => {
  /** 验证流程图卡片挂载已净化图形并支持缩放、复制、导出与源码切换。 */
  it('安全挂载清洗后的 SVG 并支持缩放、复制、导出与源码切换', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('data-ok', '1')
    mermaidMocks.renderMermaidSvg.mockResolvedValue({
      svgNode: svg,
      svgMarkup: '<svg data-ok="1"></svg>',
    })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const createObjectURL = vi.fn(() => 'blob:mock-svg')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined,
    )

    const wrapper = mount(ChatDiagramCard, {
      props: {
        diagram: {
          kind: 'diagram.mermaid.v1',
          title: '冷机排查流程',
          code: 'flowchart TD\n  A["监测"] --> B["处理"]',
          diagram_type: 'flowchart-v2',
        },
      },
    })
    await flushPromises()

    expect(wrapper.find('svg[data-ok="1"]').exists()).toBe(true)
    await wrapper.find('button[aria-label="放大流程图"]').trigger('click')
    expect(wrapper.text()).toContain('125%')
    await wrapper.find('button[aria-label="缩小流程图"]').trigger('click')
    expect(wrapper.text()).toContain('100%')
    await wrapper.find('button[aria-label="放大流程图"]').trigger('click')
    await wrapper.find('button[aria-label="重置缩放"]').trigger('click')
    expect(wrapper.text()).toContain('100%')

    await wrapper.find('button[aria-label="复制源码"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(
      'flowchart TD\n  A["监测"] --> B["处理"]',
    )

    await wrapper.find('button[aria-label="导出 SVG"]').trigger('click')
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-svg')

    await wrapper.find('button[aria-label="全屏预览"]').trigger('click')
    await flushPromises()

    await wrapper.find('button[aria-label="查看源码"]').trigger('click')
    expect(wrapper.find('pre code').text()).toContain('flowchart TD')
    wrapper.unmount()
  })

  /** 验证流程图渲染失败时回退展示告警提示与原始源码。 */
  it('渲染异常时降级展示错误提示与 Mermaid 源码', async () => {
    mermaidMocks.renderMermaidSvg.mockRejectedValueOnce(
      new Error('Mermaid 语法解析失败'),
    )
    const wrapper = mount(ChatDiagramCard, {
      props: {
        diagram: {
          kind: 'diagram.mermaid.v1',
          title: '异常流程',
          code: 'flowchart TD\n  A -->',
          diagram_type: 'flowchart',
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Mermaid 语法解析失败')
    expect(wrapper.find('pre code').text()).toContain('flowchart TD')
    wrapper.unmount()
  })

  /** 验证切到源码再切回图形时保留已渲染 SVG 并维持实时主题变更响应。 */
  it('切换查看源码再切回图形后保留已渲染图形并持续响应主题变更', async () => {
    mermaidMocks.renderMermaidSvg.mockImplementation(() => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('data-ok', '1')
      return Promise.resolve({
        svgNode: svg,
        svgMarkup: '<svg data-ok="1"></svg>',
      })
    })
    const wrapper = mount(ChatDiagramCard, {
      attachTo: document.body,
      props: {
        diagram: {
          kind: 'diagram.mermaid.v1',
          title: '冷机排查流程',
          code: 'flowchart TD\n  A["监测"] --> B["处理"]',
          diagram_type: 'flowchart-v2',
        },
      },
    })
    try {
      await flushPromises()
      expect(wrapper.find('.ai-diagram__viewport').isVisible()).toBe(true)
      expect(wrapper.find('.ai-diagram__stage svg[data-ok="1"]').exists()).toBe(
        true,
      )

      await wrapper.find('button[aria-label="查看源码"]').trigger('click')
      expect(wrapper.find('pre.ai-diagram__code code').text()).toContain(
        'flowchart TD',
      )
      const hiddenViewport = wrapper.find('.ai-diagram__viewport')
      expect(!hiddenViewport.exists() || !hiddenViewport.isVisible()).toBe(true)

      await wrapper.find('button[aria-label="查看图形"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.ai-diagram__viewport').isVisible()).toBe(true)
      expect(wrapper.find('.ai-diagram__stage svg[data-ok="1"]').exists()).toBe(
        true,
      )

      const callsBeforeTheme = mermaidMocks.renderMermaidSvg.mock.calls.length
      document.documentElement.style.color = 'rgb(17, 34, 51)'
      await vi.waitFor(() => {
        expect(mermaidMocks.renderMermaidSvg).toHaveBeenCalledTimes(
          callsBeforeTheme + 1,
        )
      })
      document.documentElement.style.color = 'rgb(68, 85, 102)'
      await vi.waitFor(() => {
        expect(mermaidMocks.renderMermaidSvg).toHaveBeenCalledTimes(
          callsBeforeTheme + 2,
        )
      })
    } finally {
      document.documentElement.style.removeProperty('color')
      wrapper.unmount()
    }
  })

  /** 验证全屏预览弹窗按宽幅尺寸属性渲染且不触发无关属性警告。 */
  it('全屏预览弹窗采用宽幅宽度且不向 DtModal 传递无效属性', async () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('data-ok', '1')
    mermaidMocks.renderMermaidSvg.mockResolvedValue({
      svgNode: svg,
      svgMarkup: '<svg data-ok="1"></svg>',
    })
    const wrapper = mount(ChatDiagramCard, {
      attachTo: document.body,
      props: {
        diagram: {
          kind: 'diagram.mermaid.v1',
          title: '全屏预览流程',
          code: 'flowchart TD\n  A["起"] --> B["止"]',
          diagram_type: 'flowchart-v2',
        },
      },
    })
    try {
      await flushPromises()
      await wrapper.find('button[aria-label="全屏预览"]').trigger('click')
      await flushPromises()

      expect(wrapper.findComponent(DtModal).props('width')).toBe(
        'min(72rem, 92vw)',
      )
      expect(document.body.querySelector('.dt-modal__panel')).not.toBeNull()
      const extraneousWarnings = warnSpy.mock.calls.filter((args) =>
        args.some(
          (item) =>
            typeof item === 'string' &&
            item.includes('Extraneous non-props attributes (size)'),
        ),
      )
      expect(extraneousWarnings).toHaveLength(0)

      document.body
        .querySelector<HTMLButtonElement>(
          '.dt-modal__head button[aria-label="关闭"]',
        )
        ?.click()
      await flushPromises()
      expect(document.body.querySelector('.dt-modal__panel')).toBeNull()
    } finally {
      wrapper.unmount()
    }
  })
})

/** 验证回复正文组件对内嵌流程图与普通代码块的分支渲染契约。 */
describe('AiReplyBody', () => {
  /** 验证闭合后的 Mermaid 代码块渲染为交互图，流式输出与普通语言保留代码块。 */
  it('仅在非流式状态下将 mermaid 代码块接管为流程图组件', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    mermaidMocks.renderMermaidSvg.mockResolvedValue({
      svgNode: svg,
      svgMarkup: '<svg></svg>',
    })

    const done = mount(AiReplyBody, {
      props: {
        text: '```mermaid\nflowchart TD\nA-->B\n```\n\n```json\n{"a":1}\n```',
        streaming: false,
      },
    })
    await flushPromises()
    expect(done.find('[data-test="ai-mermaid-diagram"]').exists()).toBe(true)
    expect(done.find('pre[data-lang="json"]').exists()).toBe(true)
    done.unmount()

    const streaming = mount(AiReplyBody, {
      props: {
        text: '```mermaid\nflowchart TD\nA-->B\n```',
        streaming: true,
      },
    })
    await flushPromises()
    expect(streaming.find('[data-test="ai-mermaid-diagram"]').exists()).toBe(
      false,
    )
    expect(streaming.find('pre[data-lang="mermaid"]').exists()).toBe(true)
    streaming.unmount()
  })
})

/** 验证数据图表卡片的挂载、数据表切换、导出与资源清理契约。 */
describe('ChatChartCard', () => {
  /** 验证图表卡片支持切换数据表、导出 PNG 并在卸载时释放实例与观察器。 */
  it('动态加载 ECharts、切换数据表与导出 PNG 并在卸载时彻底释放实例与观察器', async () => {
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const wrapper = mount(ChatChartCard, {
      props: {
        chart: {
          kind: 'chart.echarts.v1',
          title: '冷机日均功率对比',
          chart_type: 'bar',
          categories: ['12-11', '12-12'],
          series: [
            { name: '1#冷机', unit: 'kW', values: [210.5, null] },
            { name: '2#冷机', unit: 'kW', values: [245, 260] },
          ],
        },
      },
    })
    await flushPromises()

    expect(echartsMocks.init).toHaveBeenCalledTimes(1)
    expect(echartsMocks.instance.setOption).toHaveBeenCalled()
    expect(observerObserve).toHaveBeenCalledTimes(1)

    await wrapper.find('button[aria-label="导出图表 PNG"]').trigger('click')
    expect(echartsMocks.instance.getDataURL).toHaveBeenCalledTimes(1)
    expect(clickSpy).toHaveBeenCalledTimes(1)

    await wrapper.find('button[aria-label="查看数据表"]').trigger('click')
    expect(wrapper.text()).toContain('210.5')
    expect(wrapper.text()).toContain('—')

    await wrapper.find('button[aria-label="查看图表"]').trigger('click')
    await flushPromises()
    expect(echartsMocks.instance.resize).toHaveBeenCalled()

    wrapper.unmount()
    expect(echartsMocks.instance.dispose).toHaveBeenCalledTimes(1)
    expect(observerDisconnect).toHaveBeenCalledTimes(1)
  })
})
