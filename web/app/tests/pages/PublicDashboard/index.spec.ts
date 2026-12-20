/**
 * @fileoverview 公开大屏页面的自装配、主题、订阅、状态角标、联动、撤回与断线提示验证。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { __resetConfigControls, __resetModules } from '@dt/modules'
import { __resetProviders, listProviders } from '@dt/datasources'
import { applyTheme } from '@dt/tokens'
import type {
  DashboardNodeView,
  ModuleConnectionState,
  PublicDashboardPayload,
} from '@dt/contracts'

import { BizError } from '@/api/client'
import { DASHBOARD_NOT_PUBLISHED_CODE } from '@/api/dashboardShare'
import { __resetDashboardBootstrap } from '@/bootstrap/dashboard'
import PublicDashboard from '@/pages/PublicDashboard/index.vue'

const TOKEN = 'tok-1' // 测试用公开访问票据
const routePublicToken = ref(TOKEN)

vi.mock('vue-router', () => ({
  useRoute: () => ({
    /** 返回当前路由对应的公开票据参数。 */
    get params() {
      return { publicToken: routePublicToken.value }
    },
    path: `/public/${TOKEN}`,
  }),
  useRouter: () => ({ push: vi.fn() }),
}))

const connectionState = ref<ModuleConnectionState>('open')
const isConnected = computed(() => connectionState.value === 'open')
const isRejected = ref(false)
const rejectedCount = ref(0)
const publicAbnormalCloses = ref(0)
const subscribe = vi.fn<
  (
    topic: string,
    handler: (payload: Record<string, unknown>) => void,
  ) => () => void
>(() => () => undefined)
const closeChannel = vi.fn()
const openPublicChannel = vi.fn<(ticket: string) => ReturnType<typeof channel>>(
  () => channel(),
)

/** 创建测试用实时通道对象。 */
function channel() {
  return {
    isConnected,
    connectionState,
    isRejected,
    rejectedCount,
    publicAbnormalCloses,
    subscribe,
  }
}

vi.mock('@/composables/useRealtimeChannel', () => ({
  usePublicRealtimeChannel: (ticket: string) => openPublicChannel(ticket),
  useRealtimeChannel: () => channel(),
  closeRealtimeChannel: () => {
    closeChannel()
  },
}))

const getPublicDashboard =
  vi.fn<
    (token: string, signal?: AbortSignal) => Promise<PublicDashboardPayload>
  >()

vi.mock(import('@/api/dashboardShare'), async (importOriginal) => ({
  ...(await importOriginal()),
  getPublicDashboard: (token: string, signal?: AbortSignal) =>
    getPublicDashboard(token, signal),
}))

// 测试用页头模块节点
const HEADER: DashboardNodeView = {
  id: 'n-1',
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
  bindings: [],
}

// 包含实时点位绑定的测试文本节点
const LIVE_TEXT: DashboardNodeView = {
  ...HEADER,
  id: 'n-2',
  moduleType: 'text-block',
  configJson: { text: '实时' },
  bindings: [
    {
      id: 'b-1',
      fieldKey: 'text',
      sourceKind: 'opcua',
      nodeKey: 'ns=2;s=Temp',
      staticValueJson: null,
      computeJson: null,
      detailJson: null,
      transformJson: null,
    },
  ],
}

/**
 * 构造公开大屏测试文档载荷。
 * @param nodes 大屏节点列表。
 */
function payload(
  nodes: DashboardNodeView[] = [HEADER],
): PublicDashboardPayload {
  return {
    name: '公开屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    schemaVersion: 1,
    themeJson: {},
    chromeJson: {},
    updatedAt: '2026-08-14T10:00:00Z',
    nodes,
  }
}

enableAutoUnmount(afterEach)

let originalRootStyle = ''

beforeEach(() => {
  originalRootStyle = document.documentElement.style.cssText
  routePublicToken.value = TOKEN
  __resetModules()
  __resetConfigControls()
  __resetProviders()
  __resetDashboardBootstrap()
  connectionState.value = 'open'
  isRejected.value = false
  rejectedCount.value = 0
  publicAbnormalCloses.value = 0
  subscribe.mockClear()
  closeChannel.mockClear()
  openPublicChannel.mockClear()
  getPublicDashboard.mockReset()
  getPublicDashboard.mockResolvedValue(payload())
})

afterEach(() => {
  document.documentElement.style.cssText = originalRootStyle
  vi.restoreAllMocks()
})

/** 验证公开页自装配模块与数据源的能力。 */
describe('自装配', () => {
  /** 验证空注册表挂载时模块正常渲染。 */
  it('注册表清空后挂载，模块照常渲染而不是「未知模块」占位', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    await vi.waitFor(() =>
      expect(wrapper.find('.dt-header').exists()).toBe(true),
    )
    expect(wrapper.text()).not.toContain('未知')
    wrapper.unmount()
  })

  /** 验证公开页装配实时、静态与计算数据源。 */
  it('装上实时取数——公开页现在也吃 WS 推来的值（ADR-0021）', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    const kinds = listProviders().map((provider) => provider.kind)
    expect(kinds).toContain('opcua')
    expect(kinds).toContain('static')
    expect(kinds).toContain('computed')
    wrapper.unmount()
  })

  /** 验证公开页不装配历史数据源。 */
  it('仍不装历史取数：公开面没有历史端点，假曲线比没有曲线更糟', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    expect(listProviders().map((item) => item.kind)).not.toContain('archive')
    wrapper.unmount()
  })
})

/** 验证公开大屏独立主题与系统主题继承行为。 */
describe('大屏主题', () => {
  /** 验证公开快照主题仅作用于当前屏且不影响全局。 */
  it('公开快照中的独立主题作用于本屏，不修改全局主题', async () => {
    applyTheme(document.documentElement, 'light')
    const globalStyle = document.documentElement.style.cssText
    getPublicDashboard.mockResolvedValue({
      ...payload(),
      themeJson: { __base: 'emerald' },
    })
    const wrapper = mount(PublicDashboard, { attachTo: document.body })
    await flushPromises()
    const host = wrapper.get<HTMLElement>('.h-screen').element
    expect(host.classList.contains('text-text-primary')).toBe(true)
    host.style.color = 'var(--accent-primary)'

    expect(getComputedStyle(host).color).toBe('#2ee6a6')
    expect(document.documentElement.style.cssText).toBe(globalStyle)
    wrapper.unmount()
    expect(document.documentElement.style.cssText).toBe(globalStyle)
  })

  /** 验证无独立主题的公开屏跟随系统主题。 */
  it('没有独立主题的公开屏跟随当前系统主题', async () => {
    applyTheme(document.documentElement, 'light')
    const wrapper = mount(PublicDashboard, { attachTo: document.body })
    await flushPromises()
    const host = wrapper.get<HTMLElement>('.h-screen').element
    host.style.color = 'var(--accent-primary)'

    expect(host.style.getPropertyValue('--accent-primary')).toBe('')
    expect(getComputedStyle(host).color).toBe('#0098c8')
    applyTheme(document.documentElement, 'emerald')
    expect(getComputedStyle(host).color).toBe('#2ee6a6')
    wrapper.unmount()
  })

  /** 验证跨屏切换加载期间保留原主题并在完成后恢复继承。 */
  it('跨屏加载完成前保留原主题，目标无覆盖时恢复继承', async () => {
    applyTheme(document.documentElement, 'light')
    const globalStyle = document.documentElement.style.cssText
    getPublicDashboard.mockResolvedValue({
      ...payload(),
      themeJson: { __base: 'emerald' },
    })
    const wrapper = mount(PublicDashboard, { attachTo: document.body })
    await flushPromises()
    const host = wrapper.get<HTMLElement>('.h-screen').element
    host.style.color = 'var(--accent-primary)'
    /**
     * 结束目标大屏文档加载。
     * @param value 加载返回的公开大屏载荷。
     */
    let finishLoad: (value: PublicDashboardPayload) => void = () => undefined
    getPublicDashboard.mockReturnValueOnce(
      new Promise<PublicDashboardPayload>((resolve) => {
        finishLoad = resolve
      }),
    )

    routePublicToken.value = 'tok-2'
    await flushPromises()
    expect(wrapper.find('[data-test="public-switching"]').exists()).toBe(true)
    expect(getComputedStyle(host).color).toBe('#2ee6a6')
    finishLoad(payload())
    await flushPromises()

    expect(host.style.getPropertyValue('--accent-primary')).toBe('')
    expect(getComputedStyle(host).color).toBe('#0098c8')
    expect(document.documentElement.style.cssText).toBe(globalStyle)
    wrapper.unmount()
  })
})

/** 验证公开页实时主题订阅与资源释放行为。 */
describe('订阅', () => {
  /** 验证订阅主题使用公开票据别名。 */
  it('订的是公开令牌换来的别名，不是大屏主题', async () => {
    getPublicDashboard.mockResolvedValue(payload([HEADER, LIVE_TEXT]))
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    await vi.waitFor(() => expect(subscribe).toHaveBeenCalled())
    const topic = subscribe.mock.calls[0]?.[0]
    expect(topic).toBe(`public:${TOKEN}`)
    expect(String(topic)).not.toContain('dashboard:')
    wrapper.unmount()
  })

  /** 验证无实时绑定时不发起订阅。 */
  it('一条实时绑定都没有时不订任何主题', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    expect(subscribe).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证卸载公开页时关闭实时通道。 */
  it('离开这一页把通道连同票据一起收掉', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    wrapper.unmount()

    expect(closeChannel).toHaveBeenCalled()
  })
})

/** 验证公开大屏状态角标展示口径。 */
describe('状态角标', () => {
  /** 验证空节点公开大屏展示空白提示。 */
  it('公开大屏没有节点时说明这是一张空白大屏', async () => {
    getPublicDashboard.mockResolvedValue(payload([]))
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    expect(wrapper.text()).toContain('当前大屏暂无内容')
  })

  /** 验证无实时绑定时展示静态快照与数据截止提示。 */
  it('没有实时绑定就说静态快照与数据截止（ADR-0014 四）', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    const status = wrapper.get('[data-test="public-status"]').text()
    expect(status).toContain('静态快照')
    expect(status).toContain('数据截止')
    wrapper.unmount()
  })

  /** 验证有实时绑定且通道已连接时展示实时数据提示。 */
  it('有实时绑定且通道连着才说实时', async () => {
    getPublicDashboard.mockResolvedValue(payload([HEADER, LIVE_TEXT]))
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    expect(wrapper.get('[data-test="public-status"]').text()).toBe('实时数据')
    wrapper.unmount()
  })

  /** 验证通道未连接时不展示实时数据提示。 */
  it('通道没连上时不许说实时——那是一张停住的屏', async () => {
    getPublicDashboard.mockResolvedValue(payload([HEADER, LIVE_TEXT]))
    connectionState.value = 'closed'
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    expect(wrapper.get('[data-test="public-status"]').text()).toContain(
      '静态快照',
    )
    wrapper.unmount()
  })
})

/** 验证公开页本屏联动交互行为。 */
describe('联动', () => {
  /** 验证点击配置了联动规则的节点可以打开弹窗。 */
  it('公开页也跑本屏联动：点一下开出节点弹窗', async () => {
    const clickable: DashboardNodeView = {
      ...HEADER,
      id: 'n-3',
      moduleType: 'text-block',
      configJson: { text: '看明细' },
    }
    const panel: DashboardNodeView = {
      ...HEADER,
      id: 'n-4',
      moduleType: 'header',
      configJson: {},
    }
    getPublicDashboard.mockResolvedValue({
      ...payload([clickable, panel]),
      chromeJson: {
        interactions: [
          {
            id: 'r-1',
            source: { nodeId: 'n-3', event: 'click' },
            action: { type: 'openModal', target: 'n-4', title: '明细' },
          },
        ],
      },
    })
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    await vi.waitFor(() =>
      expect(wrapper.find('.dt-module--clickable').exists()).toBe(true),
    )

    await wrapper.find('.dt-module--clickable').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('明细')
    wrapper.unmount()
  })
})

/** 验证实时通道断开时的全局提示角标。 */
describe('通道断了的角标', () => {
  /** 验证存在实时绑定且断线足够久时展示离线角标。 */
  it('有实时绑定时，断够久就报出来', async () => {
    vi.useFakeTimers()
    getPublicDashboard.mockResolvedValue(payload([HEADER, LIVE_TEXT]))
    connectionState.value = 'closed'
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    await vi.advanceTimersByTimeAsync(4000)

    expect(wrapper.find('[data-test="realtime-offline"]').exists()).toBe(true)
    wrapper.unmount()
    vi.useRealTimers()
  })

  /** 验证纯静态大屏断线时不展示离线角标。 */
  it('⚠ 一张纯静态的屏不报——那是一件与画面无关的事', async () => {
    vi.useFakeTimers()
    connectionState.value = 'closed'
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    await vi.advanceTimersByTimeAsync(4000)

    expect(wrapper.find('[data-test="realtime-offline"]').exists()).toBe(false)
    wrapper.unmount()
    vi.useRealTimers()
  })
})

/** 验证公开链接撤回与通道拒绝后的复核和错误态处理。 */
describe('撤回', () => {
  /** 验证连续异常关闭后的复核策略与明确撤回停连。 */
  it('连续异常关闭后复核，临时失败留屏，明确撤回停连', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    publicAbnormalCloses.value = 2
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(1)

    getPublicDashboard.mockRejectedValueOnce(
      new BizError(50300, '暂时不可用', 503, ''),
    )
    publicAbnormalCloses.value = 3
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(true)
    expect(closeChannel).not.toHaveBeenCalled()

    getPublicDashboard.mockRejectedValueOnce(
      new BizError(
        DASHBOARD_NOT_PUBLISHED_CODE,
        '公开链接无效或已被撤回',
        404,
        '',
      ),
    )
    publicAbnormalCloses.value = 4
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(false)
    expect(closeChannel).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证切换票据后忽略旧票据的撤回响应。 */
  it('切换公开票据后忽略之前票据的撤回响应', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    let failOldCheck: ((error: BizError) => void) | undefined
    getPublicDashboard.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failOldCheck = reject
        }),
    )
    publicAbnormalCloses.value = 3
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(2)

    routePublicToken.value = 'tok-2'
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(3)
    failOldCheck?.(
      new BizError(DASHBOARD_NOT_PUBLISHED_CODE, '旧票据已撤回', 404, ''),
    )
    await flushPromises()
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(true)
    expect(closeChannel).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证通道被拒时重新复核公开状态。 */
  it('通道被拒时回头再问一次这张屏还公开吗', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(1)

    isRejected.value = true
    await flushPromises()

    expect(getPublicDashboard).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  /** 验证链接撤回后页面进入错误态。 */
  it('撤回之后落到错误态，而不是把停住的画面继续摆着', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    getPublicDashboard.mockRejectedValue(
      new BizError(
        DASHBOARD_NOT_PUBLISHED_CODE,
        '公开链接无效或已被撤回',
        404,
        '',
      ),
    )

    isRejected.value = true
    await flushPromises()

    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('加载失败')
    wrapper.unmount()
  })

  /** 验证撤回后重试会重建通道并重新加载文档。 */
  it('撤回后点重试时同步重建公开实时通道与重拉文档', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    getPublicDashboard.mockRejectedValueOnce(
      new BizError(
        DASHBOARD_NOT_PUBLISHED_CODE,
        '公开链接无效或已被撤回',
        404,
        '',
      ),
    )

    isRejected.value = true
    await flushPromises()
    expect(closeChannel).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(false)

    openPublicChannel.mockClear()
    getPublicDashboard.mockResolvedValueOnce(payload([HEADER, LIVE_TEXT]))
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text().includes('重试'))
    expect(retry).toBeDefined()
    await retry?.trigger('click')
    await flushPromises()

    expect(openPublicChannel).toHaveBeenCalledWith(TOKEN)
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证持续被拒时后续撤回仍会复核并停连。 */
  it('连续收到 4003 拒绝（isRejected 仍为 true）时，后续真正撤回仍会再次复核并停连', async () => {
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(1)

    isRejected.value = true
    rejectedCount.value += 1
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(true)
    expect(closeChannel).not.toHaveBeenCalled()

    getPublicDashboard.mockRejectedValueOnce(
      new BizError(
        DASHBOARD_NOT_PUBLISHED_CODE,
        '公开链接无效或已被撤回',
        404,
        '',
      ),
    )
    rejectedCount.value += 1
    await flushPromises()
    expect(getPublicDashboard).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-test="public-stage"]').exists()).toBe(false)
    expect(closeChannel).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

/** 验证实时通道断开时模块值的陈旧角标展示。 */
describe('通道断了：屏上的值标成可能过期', () => {
  /** 向实时订阅回调推送一条温度样例数据。 */
  function pushSample(): void {
    const handler = subscribe.mock.calls[0]?.[1]
    handler?.({
      items: [
        {
          nodeKey: 'ns=2;s=Temp',
          state: 'ok',
          value: 42,
          timestampMs: 1_700_000_000_000,
          quality: 'good',
        },
      ],
    })
  }

  /** 验证断线后保留旧值并挂出可能过期角标。 */
  it('断了以后旧值照常显示，另挂一枚角标', async () => {
    getPublicDashboard.mockResolvedValue(payload([HEADER, LIVE_TEXT]))
    const wrapper = mount(PublicDashboard)
    await flushPromises()
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalled())
    pushSample()
    await flushPromises()
    expect(wrapper.find('.dt-module-status--badge').exists()).toBe(false)

    connectionState.value = 'reconnecting'
    await flushPromises()

    expect(wrapper.get('.dt-module-status--badge').text()).toBe('数据可能过期')
    expect(wrapper.find('.dt-module-status--cover').exists()).toBe(false)
    expect(wrapper.findAll('.dt-module')).toHaveLength(2)
    wrapper.unmount()
  })

  /** 验证纯静态节点在断线时不显示可能过期角标。 */
  it('⚠ 纯静态的一格不标：常量不会因为通道断了就过期', async () => {
    getPublicDashboard.mockResolvedValue(payload([HEADER]))
    connectionState.value = 'closed'
    const wrapper = mount(PublicDashboard)
    await flushPromises()

    expect(wrapper.find('.dt-module-status--badge').exists()).toBe(false)
    wrapper.unmount()
  })
})
