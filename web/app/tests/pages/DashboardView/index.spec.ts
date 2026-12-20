/**
 * @fileoverview 大屏运行态页面的自装配、空屏提示、嵌入外壳、主题继承、序列取数与断连提示测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, ref, shallowRef } from 'vue'
import { __resetConfigControls, __resetModules } from '@dt/modules'
import { __resetProviders, listProviders } from '@dt/datasources'
import { applyTheme } from '@dt/tokens'
import type { DashboardPayload, ModuleConnectionState } from '@dt/contracts'

import type * as DashboardBootstrap from '@/bootstrap/dashboard'
import {
  __resetDashboardBootstrap,
  installDashboardSeries,
} from '@/bootstrap/dashboard'
import { OFFLINE_GRACE_MS } from '@/composables/useRealtimeOffline'
import { activateEmbed, resetEmbedContext } from '@/features/embed/context'
import DashboardView from '@/pages/DashboardView/index.vue'

vi.mock('@/bootstrap/dashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof DashboardBootstrap>()
  return {
    ...actual,
    installDashboardSeries: vi.fn(actual.installDashboardSeries),
  }
})

const routeDashboardId = ref('d-1')
vi.mock('vue-router', () => ({
  useRoute: () => ({
    /** 返回当前测试路由参数。 */
    get params() {
      return { dashboardId: routeDashboardId.value }
    },
    path: '/dashboards/d-1',
  }),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

const connectionState = ref<ModuleConnectionState>('open')
const isConnected = computed(() => connectionState.value === 'open')
vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({
    isConnected,
    connectionState,
    subscribe: vi.fn(() => () => undefined),
    onSystem: vi.fn(() => () => undefined),
  }),
}))

// 测试用运行态大屏载荷
const PAYLOAD: DashboardPayload = {
  id: 'd-1',
  projectId: 'p-1',
  name: '运行屏',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  themeJson: {},
  chromeJson: {},
  rowVersion: 1,
  schemaVersion: 1,
  isPublic: false,
  createdAt: '2026-08-14T00:00:00Z',
  updatedAt: '2026-08-14T00:00:00Z',
  nodes: [
    {
      id: 'n-1',
      dashboardId: 'd-1',
      parentId: null,
      clientKey: null,
      moduleType: 'header',
      x: 0,
      y: 0,
      w: 1920,
      h: 96,
      zIndex: 0,
      isVisible: true,
      configJson: {},
      createdAt: '2026-08-14T00:00:00Z',
      updatedAt: '2026-08-14T00:00:00Z',
      bindings: [],
    },
  ],
}

const dashboard = shallowRef<DashboardPayload | null>(PAYLOAD)
vi.mock('@/composables/useDashboardDoc', () => ({
  useDashboardDoc: () => ({
    dashboard,
    loading: ref(false),
    saving: ref(false),
    error: ref<string | null>(null),
    conflict: ref<string | null>(null),
    load: vi.fn(() => Promise.resolve(PAYLOAD)),
    save: vi.fn(),
    dispose: vi.fn(),
  }),
}))

enableAutoUnmount(afterEach)

let originalRootStyle = ''

beforeEach(() => {
  originalRootStyle = document.documentElement.style.cssText
  dashboard.value = PAYLOAD
  routeDashboardId.value = 'd-1'
  resetEmbedContext()
  connectionState.value = 'open'
  __resetModules()
  __resetConfigControls()
  __resetProviders()
  __resetDashboardBootstrap()
  vi.mocked(installDashboardSeries).mockClear()
})

afterEach(() => {
  document.documentElement.style.cssText = originalRootStyle
  vi.restoreAllMocks()
  resetEmbedContext()
})

/** 验证运行态页面挂载时自主注册模块与数据源提供器。 */
describe('自装配', () => {
  /** 验证注册表清空后挂载页面仍能正常渲染已注册模块。 */
  it('注册表清空后挂载，模块照常渲染而不是「未知模块」占位', async () => {
    const wrapper = mount(DashboardView)
    await flushPromises()

    await vi.waitFor(() =>
      expect(wrapper.find('.dt-header').exists()).toBe(true),
    )
    expect(wrapper.text()).not.toContain('未知')
    wrapper.unmount()
  })

  /** 验证实时、历史、静态与计算四类数据源提供器均已注册。 */
  it('实时与历史 provider 都在场——archive 绑定不再一律拒绝取数', async () => {
    const wrapper = mount(DashboardView)
    await flushPromises()

    const kinds = listProviders().map((provider) => provider.kind)
    expect(kinds).toContain('opcua')
    expect(kinds).toContain('archive')
    expect(kinds).toContain('static')
    expect(kinds).toContain('computed')
    wrapper.unmount()
  })
})

/** 验证大屏无节点与有节点时的空态展示逻辑。 */
describe('空屏', () => {
  /** 验证大屏没有任何节点时显示空内容提示。 */
  it('一个节点都没有时说这张屏还没有内容', async () => {
    dashboard.value = { ...PAYLOAD, nodes: [] }
    const wrapper = mount(DashboardView)
    await flushPromises()

    expect(wrapper.find('[data-test="dashboard-empty"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('当前大屏暂无内容')
  })

  /** 验证大屏存在节点时不显示空态提示。 */
  it('有节点时不摆空态', async () => {
    const wrapper = mount(DashboardView)
    await flushPromises()

    expect(wrapper.find('[data-test="dashboard-empty"]').exists()).toBe(false)
  })
})

/** 验证嵌入模式与普通运行态下的返回入口显示、缩放与指针响应。 */
describe('嵌入外壳', () => {
  /** 验证返回入口正确接收画布缩放与上下留白CSS变量。 */
  it('返回入口获得舞台缩放和上下留白，用于避开 4K 画布底部按钮', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        /**
         * 初始化尺寸观察桩。
         *
         * @param onResize 尺寸变化回调。
         */
        constructor(
          private readonly onResize: (
            entries: { contentRect: DOMRectReadOnly }[],
          ) => void,
        ) {}

        /** 立即触发一次模拟尺寸回调。 */
        observe(): void {
          this.onResize([
            { contentRect: new DOMRectReadOnly(0, 0, 3840, 2400) },
          ])
        }

        /** 模拟停止尺寸观察。 */
        disconnect(): void {}
      },
    )
    try {
      const wrapper = mount(DashboardView)
      await flushPromises()
      const { style } = wrapper.get<HTMLElement>('.dashboard-back').element
      expect(style.getPropertyValue('--dt-dashboard-scale')).toBe('2')
      expect(style.getPropertyValue('--dt-dashboard-letterbox-y')).toBe('120px')
      wrapper.unmount()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  /** 验证返回入口淡出后禁用指针事件并在鼠标移动后恢复。 */
  it('返回入口淡出后放行指针，移动鼠标可重新操作', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(DashboardView)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(3000)
      const back = wrapper.get('.dashboard-back')
      expect(back.classes()).toContain('pointer-events-none')
      await wrapper.trigger('mousemove')
      expect(back.classes()).not.toContain('pointer-events-none')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证普通模式显示返回入口而嵌入模式隐藏返回入口。 */
  it('普通运行态保留返回工作台入口，嵌入态不显示', async () => {
    const normal = mount(DashboardView)
    await flushPromises()
    expect(normal.text()).toContain('返回工作台')

    activateEmbed('emerald')
    await flushPromises()
    expect(normal.text()).not.toContain('返回工作台')
    normal.unmount()
  })
})

/** 验证运行态大屏主题继承、覆盖优先级与跨屏切换行为。 */
describe('大屏主题', () => {
  /** 验证未配置单屏主题时继承并实时跟随系统主题。 */
  it('未单独设置时继承系统主题，并跟随系统换色', async () => {
    applyTheme(document.documentElement, 'light')
    const wrapper = mount(DashboardView, { attachTo: document.body })
    await flushPromises()
    const host = wrapper.get<HTMLElement>('.h-screen').element
    expect(host.classList.contains('text-text-primary')).toBe(true)
    host.style.color = 'var(--accent-primary)'

    expect(host.style.getPropertyValue('--accent-primary')).toBe('')
    expect(getComputedStyle(host).color).toBe('#0098c8')
    applyTheme(document.documentElement, 'emerald')
    expect(getComputedStyle(host).color).toBe('#2ee6a6')
    wrapper.unmount()
  })

  /** 验证已保存单屏主题优先于嵌入主题且不污染全局样式。 */
  it('已保存的深色主题优先于嵌入浅色主题，且不改全局', async () => {
    activateEmbed('light')
    applyTheme(document.documentElement, 'light')
    const globalStyle = document.documentElement.style.cssText
    dashboard.value = { ...PAYLOAD, themeJson: { __base: 'dark-tech' } }
    const wrapper = mount(DashboardView, { attachTo: document.body })
    await flushPromises()
    const host = wrapper.get<HTMLElement>('.h-screen').element
    host.style.color = 'var(--accent-primary)'

    expect(getComputedStyle(host).getPropertyValue('--surface-base')).toBe(
      '#010d1e',
    )
    expect(host.style.colorScheme).toBe('dark')
    expect(document.documentElement.style.cssText).toBe(globalStyle)
    wrapper.unmount()
    expect(document.documentElement.style.cssText).toBe(globalStyle)
  })

  /** 验证切换大屏期间保留过渡主题并在新屏清空配置后恢复系统主题。 */
  it('跨屏期间沿用已加载主题，新屏清除覆盖后恢复系统主题', async () => {
    applyTheme(document.documentElement, 'light')
    const globalStyle = document.documentElement.style.cssText
    dashboard.value = { ...PAYLOAD, themeJson: { __base: 'emerald' } }
    const wrapper = mount(DashboardView, { attachTo: document.body })
    await flushPromises()
    const host = wrapper.get<HTMLElement>('.h-screen').element
    host.style.color = 'var(--accent-primary)'
    expect(getComputedStyle(host).color).toBe('#2ee6a6')

    routeDashboardId.value = 'd-2'
    await flushPromises()
    expect(getComputedStyle(host).color).toBe('#2ee6a6')
    dashboard.value = { ...PAYLOAD, id: 'd-2', themeJson: {} }
    await flushPromises()

    expect(host.style.getPropertyValue('--accent-primary')).toBe('')
    expect(getComputedStyle(host).color).toBe('#0098c8')
    expect(document.documentElement.style.cssText).toBe(globalStyle)
    wrapper.unmount()
  })
})

/** 验证序列取数提供器注册与实时刷新端口装配。 */
describe('序列取数与刷新节拍', () => {
  /** 验证台账数据源提供器已注册可用。 */
  it('台账 provider 也在场——dataset 绑定不再是「这一种没登记过」', async () => {
    const wrapper = mount(DashboardView)
    await flushPromises()

    expect(listProviders().map((provider) => provider.kind)).toContain(
      'dataset',
    )
    wrapper.unmount()
  })

  /** 验证装配序列取数时传入读点函数、连接态读取器与节拍函数。 */
  it('装序列取数时把快照读取器、连接态与节拍一起带上', async () => {
    const wrapper = mount(DashboardView)
    await flushPromises()

    const ports = vi.mocked(installDashboardSeries).mock.calls[0]?.[0]
    expect(ports?.readPoint).toBeTypeOf('function')
    expect(ports?.connectionState?.()).toBe('open')
    expect(ports?.seriesEpoch).toBeTypeOf('function')
    wrapper.unmount()
  })
})

/** 验证实时通道断连宽限期前后的离线提示角标行为。 */
describe('通道断了要说出来', () => {
  /** 验证通道连接正常时不显示离线角标。 */
  it('连着的时候不画任何角标', async () => {
    const wrapper = mount(DashboardView)
    await flushPromises()

    expect(wrapper.find('[data-test="realtime-offline"]').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证断连超过宽限期后显示离线提示角标及说明文案。 */
  it('断够宽限期后角标出现，且说的是后果不是协议名', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(DashboardView)
      await flushPromises()

      connectionState.value = 'closed'
      await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS)
      await flushPromises()

      const badge = wrapper.find('[data-test="realtime-offline"]')
      expect(badge.exists()).toBe(true)
      expect(badge.text()).toContain('数值停在断开前')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
