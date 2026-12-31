/**
 * @fileoverview 验证编辑器全屏预览中的联动规则执行、焦点接管以及
 * 首屏截图就绪判定对模块加载、媒体资源、绑定数据与报告正文的等待契约。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { RUNTIME_DATA_KEY, useRuntimeData, type BindingSlot } from '@dt/runtime'
import { DtSpinner } from '@dt/ui'
import { defineComponent, onMounted, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import EditorPreview from '@/pages/DashboardEditor/components/EditorPreview.vue'

// 模拟可交互选择控件的测试模块清单
const PICKER: ModuleManifest = {
  type: 'picker',
  displayName: '挑一格',
  category: '演示',
  chrome: 'bare',
  emitsInteractions: true,
  interactionEvents: ['select'],
  initialSelection: (_config, activeValue) => activeValue || 'b',
  defaultSize: { width: 200, height: 48 },
  configSchema: [],
  bindings: [],
  component: () =>
    Promise.resolve({
      default: {
        props: { config: Object, values: Object, meta: Object },
        emits: ['interaction'],
        template: `<div>
          <button
            v-for="value in ['a', 'b']"
            :key="value"
            :data-test="'pick-' + value"
            @click="$emit('interaction', { event: 'select', value })"
          >{{ value }}</button>
          <i data-test="active">{{ meta?.activeValue ?? '' }}</i>
        </div>`,
      },
    }),
}

// 无交互能力的普通演示模块清单
const PLAIN: ModuleManifest = {
  ...PICKER,
  type: 'plain',
  emitsInteractions: false,
  component: () =>
    Promise.resolve({ default: { template: '<i data-test="plain" />' } }),
}

/**
 * 根据模块类型获取测试清单。
 * @param moduleType 模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === PICKER.type) return PICKER
  return moduleType === PLAIN.type ? PLAIN : undefined
}

/**
 * 构造测试用大屏节点。
 * @param id 节点标识
 * @param moduleType 模块类型标识
 * @param over 需要覆盖的节点字段
 */
function node(
  id: string,
  moduleType: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd-1',
    parentId: null,
    clientKey: null,
    moduleType,
    x: 0,
    y: 0,
    w: 200,
    h: 48,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    bindings: [],
    ...over,
  }
}

// 默认预览场景节点集合
const NODES = [node('n-pick', PICKER.type), node('n-panel', PLAIN.type)]

/**
 * 挂载编辑器预览组件并等待交互控件就绪。
 * @param chromeJson 大屏外观与联动配置
 * @param nodes 渲染的节点列表
 */
async function open(chromeJson: Record<string, unknown>, nodes = NODES) {
  const wrapper = mount(EditorPreview, {
    props: {
      nodes,
      design: { width: 1920, height: 1080 },
      getManifest,
      chromeJson,
      dashboardId: 'd-1',
    },
  })
  await flushPromises()
  await vi.waitFor(() =>
    expect(wrapper.find('[data-test="pick-a"]').exists()).toBe(true),
  )
  return wrapper
}

/** 构造隐藏目标节点的测试联动规则。 */
function hideRule() {
  return {
    id: 'r-hide',
    source: { nodeId: 'n-pick', event: 'select' },
    action: { type: 'hide', targets: ['n-panel'] },
  }
}

/** 构造按值跨屏跳转的测试联动规则。 */
function jumpRule() {
  return {
    id: 'r-jump',
    source: { nodeId: 'n-pick', event: 'select' },
    action: {
      type: 'navigateByValue',
      routes: [
        { value: 'a', target: 'd-1' },
        { value: 'b', target: 'd-2' },
      ],
    },
  }
}

/** 验证预览模式下的页内联动、高亮同步、跳转提示与焦点接管。 */
describe('预览里的联动', () => {
  /** 验证初选值重放页内显隐且不触发进场跳转提示。 */
  it('用渲染控件的实际初选重放显隐，进场不跳转', async () => {
    const wrapper = await open(
      {
        interactions: [
          jumpRule(),
          {
            id: 'r-init',
            source: { nodeId: 'n-pick', event: 'select' },
            action: {
              type: 'setActive',
              groups: [
                { value: 'a', targets: ['n-panel'] },
                { value: 'b', targets: ['n-panel'] },
              ],
            },
          },
        ],
      },
      [
        node('n-pick', PICKER.type),
        node('n-panel', PLAIN.type, { isVisible: false }),
      ],
    )
    try {
      await vi.waitFor(() =>
        expect(wrapper.find('[data-test="plain"]').exists()).toBe(true),
      )
      expect(wrapper.find('[data-test="preview-jump-notice"]').exists()).toBe(
        false,
      )
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证页内隐藏规则在点击交互控件后生效。 */
  it('页内规则当真生效：点一格，被控制的那个节点就没了', async () => {
    const wrapper = await open({ interactions: [hideRule()] })
    expect(wrapper.find('[data-test="plain"]').exists()).toBe(true)

    await wrapper.get('[data-test="pick-a"]').trigger('click')

    expect(wrapper.find('[data-test="plain"]').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证指向当前大屏的选项会同步为高亮值。 */
  it('高亮跟着当前这张屏走：指向本屏的那一格就是选中值', async () => {
    const wrapper = await open({ interactions: [jumpRule()] })

    expect(wrapper.get('[data-test="active"]').text()).toBe('a')
    wrapper.unmount()
  })

  /** 验证触发跨屏跳转规则时展示不执行跳转的提示。 */
  it('跨屏跳转不跳走，但要说一句：静默不动与「模块坏了」分不出来', async () => {
    const wrapper = await open({ interactions: [jumpRule()] })

    await wrapper.get('[data-test="pick-b"]').trigger('click')

    expect(wrapper.get('[data-test="preview-jump-notice"]').text()).toContain(
      '预览模式不执行跳转',
    )
    wrapper.unmount()
  })

  /** 验证点击指向当前大屏的选项时不展示跳转提示。 */
  it('点的是指向本屏那一格时不摆提示：运行态在那一档也什么都不做', async () => {
    const wrapper = await open({ interactions: [jumpRule()] })

    await wrapper.get('[data-test="pick-a"]').trigger('click')

    expect(wrapper.find('[data-test="preview-jump-notice"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  /** 验证无跳转规则时不展示跳转提示。 */
  it('没配跳转规则时点了不摆那句提示', async () => {
    const wrapper = await open({ interactions: [hideRule()] })

    await wrapper.get('[data-test="pick-a"]').trigger('click')

    expect(wrapper.find('[data-test="preview-jump-notice"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  /** 验证全屏预览挂载后接管键盘焦点。 */
  it('全屏预览挂载后主动接管键盘焦点，避免焦点留在底层工具栏', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const wrapper = mount(EditorPreview, {
      attachTo: document.body,
      props: {
        nodes: NODES,
        design: { width: 1920, height: 1080 },
        getManifest,
        chromeJson: {},
        dashboardId: 'd-1',
      },
    })
    try {
      await flushPromises()
      expect(wrapper.attributes('tabindex')).toBe('-1')
      expect(document.activeElement).toBe(wrapper.element)
    } finally {
      wrapper.unmount()
      trigger.remove()
    }
  })
})

/** 验证用于缩略图的静态首屏渲染与就绪回调。 */
describe('保存用的预览首屏', () => {
  /** 验证等待可见模块加载完成后抛出带底色与初始显隐的舞台元素。 */
  it('等可见模块完成加载，交出带底色、采用初始显隐的独立画面', async () => {
    /** 释放异步模块加载的占位回调。 */
    let release = (): void => {}
    const loading = new Promise<void>((resolve) => {
      release = resolve
    })
    const manifest = {
      ...PLAIN,
      component: async () => {
        await loading
        return { default: { template: '<i class="first-frame" />' } }
      },
    }
    const wrapper = mount(EditorPreview, {
      props: {
        thumbnail: true,
        themeJson: { __background: 'solid' },
        nodes: [
          node('visible', 'plain'),
          node('popup', 'plain', { isVisible: false }),
        ],
        design: { width: 900, height: 600 },
        getManifest: () => manifest,
        chromeJson: {},
        dashboardId: 'd-1',
      },
    })
    try {
      await flushPromises()
      expect(wrapper.emitted('captureReady')).toBeUndefined()
      release()
      await vi.waitFor(() =>
        expect(wrapper.emitted('captureReady')).toHaveLength(1),
      )
      const stage = wrapper.get('.dt-dashboard-stage')
      expect(wrapper.emitted('captureReady')?.[0]).toEqual([stage.element])
      expect(stage.findAll('.first-frame')).toHaveLength(1)
      expect(stage.classes()).toContain('bg-surface-base')
      expect(stage.attributes('style')).toContain('width: 900px')
      expect(wrapper.attributes('data-static-frame')).toBeDefined()
      expect(wrapper.attributes('data-dashboard-background')).toBe('solid')
      expect(wrapper.find('[data-test="close-preview"]').exists()).toBe(false)
      expect(wrapper.attributes('inert')).toBeDefined()
    } finally {
      wrapper.unmount()
    }
  })
})

/** 验证首屏就绪信号对图表、模型与图片解码的等待时机。 */
describe('首屏素材就绪', () => {
  /**
   * 验证慢素材完成后才触发就绪回调，提前卸载时不回调。
   * @param leave 是否在素材完成前卸载组件
   */
  it.each([false, true])(
    '慢图表、模型和图片完成后才回调，提前卸载=%s',
    async (leave) => {
      const showChart = ref(false)
      const loadingModel = ref(true)
      /** 结束模拟图片解码的占位回调。 */
      let finishImage = (): void => {}
      const imageLoad = new Promise<void>((resolve) => {
        finishImage = resolve
      })
      const decode = vi.fn(() => imageLoad)
      /** 结束历史序列加载状态的占位回调。 */
      let finishHistory = (): void => {}
      const fixture = defineComponent({
        /** 初始化历史序列、图片引用与测试组件状态。 */
        setup() {
          finishHistory =
            useRuntimeData().observeSeries?.(
              'history',
              [],
              new Map([['series', { state: 'pending' }]]),
            ) ?? (() => {})
          const image = ref<HTMLImageElement | null>(null)
          onMounted(() => {
            if (image.value)
              Object.defineProperty(image.value, 'decode', { value: decode })
          })
          return { showChart, loadingModel, image }
        },
        template: `<div>
        <div class="dt-chart__body"><canvas v-if="showChart" /></div>
        <span v-if="loadingModel" class="twin-overlay__progress">模型加载中</span>
        <img ref="image" loading="lazy" src="screen.png" />
      </div>`,
      })
      const wrapper = mount(EditorPreview, {
        props: {
          thumbnail: true,
          nodes: [node('n-plain', 'plain')],
          design: { width: 900, height: 600 },
          getManifest: () => ({
            ...PLAIN,
            component: () => Promise.resolve({ default: fixture }),
          }),
          chromeJson: {},
          dashboardId: 'd-1',
        },
      })
      /** 等待下一帧渲染回调完成。 */
      const nextPaint = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      try {
        await vi.waitFor(() => expect(wrapper.find('img').exists()).toBe(true))
        if (leave) finishHistory()
        await nextPaint()
        expect(decode).not.toHaveBeenCalled()
        loadingModel.value = false
        await nextPaint()
        expect(decode).not.toHaveBeenCalled()
        showChart.value = true
        if (!leave) {
          await nextPaint()
          expect(decode).not.toHaveBeenCalled()
          finishHistory()
        }
        await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce())
        expect(wrapper.get('img').element.loading).toBe('eager')
        expect(wrapper.emitted('captureReady')).toBeUndefined()
        if (leave) wrapper.unmount()
        finishImage()
        await flushPromises()
        await nextPaint()
        if (leave) expect(wrapper.emitted('captureReady')).toBeUndefined()
        else expect(wrapper.emitted('captureReady')).toHaveLength(1)
      } finally {
        if (!leave) wrapper.unmount()
      }
    },
  )
})

/** 验证首屏就绪信号对绑定首值与报告正文的等待。 */
describe('预览首屏的数据', () => {
  /**
   * 验证点位首值到达或超时离线后才触发首屏就绪。
   * @param outcome 点位状态分支标识
   */
  it.each(['resolved', 'offline'])(
    '等待已绑定点位的首值，离线也能出图：%s',
    async (outcome) => {
      vi.useFakeTimers()
      const slot = ref<BindingSlot>({ state: 'pending' })
      const sample = node('n-value', PLAIN.type)
      sample.bindings = [
        {
          id: 'b-value',
          nodeId: sample.id,
          fieldKey: 'reading',
          sourceKind: 'opcua',
          nodeKey: 's:p',
          staticValueJson: null,
          computeJson: null,
          detailJson: null,
          transformJson: null,
          createdAt: sample.createdAt,
          updatedAt: sample.updatedAt,
        },
      ]
      const wrapper = mount(EditorPreview, {
        props: {
          thumbnail: true,
          nodes: [sample],
          design: { width: 900, height: 600 },
          getManifest,
          chromeJson: {},
          dashboardId: 'd-1',
        },
        global: {
          provide: {
            [RUNTIME_DATA_KEY]: { readBinding: () => () => slot.value },
          },
        },
      })
      try {
        await flushPromises()
        await vi.advanceTimersByTimeAsync(500)
        expect(wrapper.emitted('captureReady')).toBeUndefined()
        if (outcome === 'resolved') slot.value = { state: 'ok', value: 21 }
        await vi.advanceTimersByTimeAsync(outcome === 'offline' ? 15000 : 100)
        expect(wrapper.emitted('captureReady')).toHaveLength(1)
      } finally {
        wrapper.unmount()
        vi.useRealTimers()
      }
    },
  )

  /** 验证报告正文渲染完成后才触发首屏就绪回调。 */
  it('报告从请求进入异步文档组件后，等到正文渲染才截首屏', async () => {
    vi.useFakeTimers()
    const step = ref<'request' | 'import' | 'rendered'>('request')
    const report = defineComponent({
      components: { DtSpinner },
      setup: () => ({ step }),
      template: `<div class="report-host">
        <DtSpinner v-if="step === 'request'" />
        <div v-else class="report-host__body"><div v-if="step === 'rendered'" class="report-document">报告正文</div></div>
      </div>`,
    })
    const wrapper = mount(EditorPreview, {
      props: {
        thumbnail: true,
        nodes: [node('n-report', PLAIN.type)],
        design: { width: 900, height: 600 },
        getManifest: () => ({
          ...PLAIN,
          component: () => Promise.resolve({ default: report }),
        }),
        chromeJson: {},
        dashboardId: 'd-1',
      },
    })
    try {
      await flushPromises()
      await vi.advanceTimersByTimeAsync(300)
      expect(wrapper.emitted('captureReady')).toBeUndefined()
      step.value = 'import'
      await vi.advanceTimersByTimeAsync(300)
      expect(wrapper.emitted('captureReady')).toBeUndefined()
      step.value = 'rendered'
      await vi.advanceTimersByTimeAsync(100)
      expect(wrapper.emitted('captureReady')).toHaveLength(1)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })
})
