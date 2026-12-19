/**
 * @fileoverview 契约：编辑器的全屏预览**按运行态口径跑联动**——控件上抛的事件
 * 真去改显隐、真开弹窗，高亮真跟着「当前这张屏」走；只有跨屏跳转不跳，换成一句
 * 说明。⚠ 不装引擎的话，预览里点页签栏这类控件是彻底静默的：高亮挪一下、屏不换、
 * 一句话都没有，与「模块坏了」分不出来。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { RUNTIME_DATA_KEY, useRuntimeData, type BindingSlot } from '@dt/runtime'
import { DtSpinner } from '@dt/ui'
import { defineComponent, onMounted, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import EditorPreview from '@/pages/DashboardEditor/components/EditorPreview.vue'

/** 替页签栏这类控件：两格，点哪一格就带哪一格的值上抛「选项点击」。 */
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

const PLAIN: ModuleManifest = {
  ...PICKER,
  type: 'plain',
  emitsInteractions: false,
  component: () =>
    Promise.resolve({ default: { template: '<i data-test="plain" />' } }),
}

function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === PICKER.type) return PICKER
  return moduleType === PLAIN.type ? PLAIN : undefined
}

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

const NODES = [node('n-pick', PICKER.type), node('n-panel', PLAIN.type)]

/** 挂上预览；`chromeJson` 就是草稿里那只外观袋，联动规则在它的 interactions 段。 */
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
  // 异步 chunk：等那一格真渲染出来，别用定时器碰运气
  await flushPromises()
  await vi.waitFor(() =>
    expect(wrapper.find('[data-test="pick-a"]').exists()).toBe(true),
  )
  return wrapper
}

function hideRule() {
  return {
    id: 'r-hide',
    source: { nodeId: 'n-pick', event: 'select' },
    action: { type: 'hide', targets: ['n-panel'] },
  }
}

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

describe('预览里的联动', () => {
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

  it('页内规则当真生效：点一格，被控制的那个节点就没了', async () => {
    const wrapper = await open({ interactions: [hideRule()] })
    expect(wrapper.find('[data-test="plain"]').exists()).toBe(true)

    await wrapper.get('[data-test="pick-a"]').trigger('click')

    expect(wrapper.find('[data-test="plain"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('高亮跟着当前这张屏走：指向本屏的那一格就是选中值', async () => {
    const wrapper = await open({ interactions: [jumpRule()] })

    expect(wrapper.get('[data-test="active"]').text()).toBe('a')
    wrapper.unmount()
  })

  it('跨屏跳转不跳走，但要说一句：静默不动与「模块坏了」分不出来', async () => {
    const wrapper = await open({ interactions: [jumpRule()] })

    await wrapper.get('[data-test="pick-b"]').trigger('click')

    expect(wrapper.get('[data-test="preview-jump-notice"]').text()).toContain(
      '预览模式不执行跳转',
    )
    wrapper.unmount()
  })

  it('点的是指向本屏那一格时不摆提示：运行态在那一档也什么都不做', async () => {
    const wrapper = await open({ interactions: [jumpRule()] })

    await wrapper.get('[data-test="pick-a"]').trigger('click')

    expect(wrapper.find('[data-test="preview-jump-notice"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  it('没配跳转规则时点了不摆那句提示', async () => {
    const wrapper = await open({ interactions: [hideRule()] })

    await wrapper.get('[data-test="pick-a"]').trigger('click')

    expect(wrapper.find('[data-test="preview-jump-notice"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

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

describe('保存用的预览首屏', () => {
  it('等可见模块完成加载，交出带底色、采用初始显隐的独立画面', async () => {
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

describe('首屏素材就绪', () => {
  it.each([false, true])(
    '慢图表、模型和图片完成后才回调，提前卸载=%s',
    async (leave) => {
      const showChart = ref(false)
      const loadingModel = ref(true)
      let finishImage = (): void => {}
      const imageLoad = new Promise<void>((resolve) => {
        finishImage = resolve
      })
      const decode = vi.fn(() => imageLoad)
      let finishHistory = (): void => {}
      const fixture = defineComponent({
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

describe('预览首屏的数据', () => {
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
