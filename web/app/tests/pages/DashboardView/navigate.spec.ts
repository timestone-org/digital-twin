/**
 * @fileoverview 校验大屏运行页返回导航、跨屏跳转拦截、页签当前屏高亮与互斥显隐重放行为。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref, shallowRef } from 'vue'
import { __resetConfigControls, __resetModules } from '@dt/modules'
import { __resetProviders } from '@dt/datasources'
import type { DashboardPayload } from '@dt/contracts'

import { __resetDashboardBootstrap } from '@/bootstrap/dashboard'
import DashboardView from '@/pages/DashboardView/index.vue'

const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
const historyState = { back: null as string | null }

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { dashboardId: 'd-1' }, path: '/dashboards/d-1' }),
  useRouter: () => ({
    push,
    back,
    replace,
    options: { history: { state: historyState } },
  }),
}))

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({
    isConnected: ref(true),
    connectionState: ref('open'),
    subscribe: vi.fn(() => () => undefined),
    onSystem: vi.fn(() => () => undefined),
  }),
}))

const dashboard = shallowRef<DashboardPayload | null>(null)

vi.mock('@/composables/useDashboardDoc', () => ({
  useDashboardDoc: () => ({
    dashboard,
    loading: ref(false),
    saving: ref(false),
    error: ref<string | null>(null),
    conflict: ref<string | null>(null),
    load: vi.fn(() => Promise.resolve(dashboard.value)),
    save: vi.fn(),
    dispose: vi.fn(),
  }),
}))

/**
 * 构造包含单条跳转规则的大屏测试载荷。
 *
 * @param target 跳转目标大屏标识
 */
function payloadJumpingTo(target: string): DashboardPayload {
  return {
    id: 'd-1',
    projectId: 'p-1',
    name: '总览屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {
      interactions: [
        {
          id: 'r-1',
          source: { nodeId: 'n-1', event: 'click' },
          action: { type: 'navigate', target },
        },
      ],
    },
    rowVersion: 1,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '2026-08-18T00:00:00Z',
    updatedAt: '2026-08-18T00:00:00Z',
    nodes: [
      {
        id: 'n-1',
        dashboardId: 'd-1',
        parentId: null,
        clientKey: null,
        moduleType: 'text-block',
        x: 0,
        y: 0,
        w: 400,
        h: 80,
        zIndex: 0,
        isVisible: true,
        configJson: { text: '进能耗屏' },
        createdAt: '2026-08-18T00:00:00Z',
        updatedAt: '2026-08-18T00:00:00Z',
        bindings: [],
      },
    ],
  }
}

beforeEach(() => {
  push.mockClear()
  back.mockClear()
  replace.mockClear()
  historyState.back = null
  dashboard.value = null
  __resetModules()
  __resetConfigControls()
  __resetProviders()
  __resetDashboardBootstrap()
})

/** 运行页返回按钮行为。 */
describe('运行页返回', () => {
  /** 验证存在站内上一页历史时返回按钮执行后退。 */
  it('从上一张大屏进入时，返回按钮后退一条历史', async () => {
    historyState.back = '/dashboards/d-0'
    const wrapper = mount(DashboardView)
    try {
      await wrapper.get('.dashboard-back button').trigger('click')
      expect(back).toHaveBeenCalledOnce()
      expect(push).not.toHaveBeenCalled()
      expect(replace).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证无站内来路时返回按钮跳转回工作台。 */
  it('没有站内来路时回到工作台', async () => {
    const wrapper = mount(DashboardView)
    try {
      await wrapper.get('.dashboard-back button').trigger('click')
      expect(replace).toHaveBeenCalledWith('/')
      expect(back).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})

/**
 * 挂载运行页并点击可交互测试模块。
 *
 * @param target 跳转目标大屏标识
 */
async function clickTheModule(target: string) {
  dashboard.value = payloadJumpingTo(target)
  const wrapper = mount(DashboardView)
  await flushPromises()
  await vi.waitFor(() =>
    expect(wrapper.find('.dt-module--clickable').exists()).toBe(true),
  )
  await wrapper.find('.dt-module--clickable').trigger('click')
  return wrapper
}

/** 跨屏跳转路由行为。 */
describe('跨屏跳转', () => {
  /** 验证点击跳转模块时导航至目标大屏路由。 */
  it('点配了跳转规则的模块，跳到目标大屏的运行态路由', async () => {
    const wrapper = await clickTheModule('d-2')

    expect(push).toHaveBeenCalledWith({
      name: 'dashboard-view',
      params: { dashboardId: 'd-2' },
    })
    wrapper.unmount()
  })

  /** 验证跳转目标为当前大屏时不触发路由跳转。 */
  it('目标就是当前这张屏时一次都不跳', async () => {
    const wrapper = await clickTheModule('d-1')

    expect(push).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

/** 构造包含跨屏页签栏的大屏测试载荷。 */
function payloadWithTabs(): DashboardPayload {
  return {
    ...payloadJumpingTo('d-2'),
    chromeJson: {
      interactions: [
        {
          id: 'r-tabs',
          source: { nodeId: 'n-1', event: 'select' },
          action: {
            type: 'navigateByValue',
            routes: [
              { value: 'here', target: 'd-1' },
              { value: 'there', target: 'd-2' },
            ],
          },
        },
      ],
    },
    nodes: [
      {
        id: 'n-1',
        dashboardId: 'd-1',
        parentId: null,
        clientKey: null,
        moduleType: 'nav-tabs',
        x: 0,
        y: 0,
        w: 420,
        h: 48,
        zIndex: 0,
        isVisible: true,
        configJson: {
          items: [
            { label: '本屏', emitValue: 'here' },
            { label: '那屏', emitValue: 'there' },
          ],
          activeIndex: 2,
        },
        createdAt: '2026-08-18T00:00:00Z',
        updatedAt: '2026-08-18T00:00:00Z',
        bindings: [],
      },
    ],
  }
}

/** 挂载运行页并等待页签栏渲染完成。 */
async function openTabs() {
  dashboard.value = payloadWithTabs()
  const wrapper = mount(DashboardView)
  await flushPromises()
  await vi.waitFor(() =>
    expect(wrapper.findAll('.dt-tabs__item').length).toBe(2),
  )
  return wrapper
}

/**
 * 提取当前处于激活状态的页签文案列表。
 *
 * @param wrapper 已挂载的运行页包装器
 */
function activeLabels(wrapper: Awaited<ReturnType<typeof openTabs>>): string[] {
  return wrapper
    .findAll('.dt-tabs__item')
    .filter((item) => item.attributes('aria-pressed') === 'true')
    .map((item) => item.text())
}

/** 页签栏当前屏高亮与切换行为。 */
describe('页签栏认出自己在哪张屏', () => {
  /** 验证页签栏优先高亮指向当前大屏的选项。 */
  it('高亮落在指向当前这张屏的那一格，压过配置里的「默认选中」', async () => {
    const wrapper = await openTabs()

    expect(activeLabels(wrapper)).toEqual(['本屏'])
    wrapper.unmount()
  })

  /** 验证点击其他页签可正常跳转至对应大屏。 */
  it('点另一格照旧跳过去', async () => {
    const wrapper = await openTabs()

    await wrapper.findAll('.dt-tabs__item')[1]?.trigger('click')

    expect(push).toHaveBeenCalledWith({
      name: 'dashboard-view',
      params: { dashboardId: 'd-2' },
    })
    wrapper.unmount()
  })
})

/** 验证互斥显隐规则基于页签初选重放且共享节点在命中组中保持可见。 */
it('历史互斥规则从真实页签初选重放，共享图元在任一命中组都可见', async () => {
  const board = payloadWithTabs()
  const tab = board.nodes[0]
  if (tab === undefined) throw new Error('缺少合成页签')
  const titles = ['共同内容', '本屏详情', '其它详情']
  board.nodes.push(
    ...titles.map((text, i) => ({
      ...tab,
      id: 'card-' + i,
      moduleType: 'text-block',
      isVisible: false,
      configJson: { text },
      y: 80 + i * 70,
    })),
  )
  board.chromeJson = {
    interactions: [
      {
        id: '共同图元',
        source: { nodeId: tab.id, event: 'select' },
        action: {
          type: 'setActive',
          groups: [
            { value: 'here', targets: ['card-0', 'card-1'] },
            { value: 'there', targets: ['card-0', 'card-2'] },
          ],
        },
      },
    ],
  }
  dashboard.value = board
  const wrapper = mount(DashboardView)
  try {
    await flushPromises()
    await vi.waitFor(() =>
      expect(wrapper.findAll('.dt-tabs__item')).toHaveLength(2),
    )
    /**
     * 判断包含指定文本的节点当前是否可见。
     *
     * @param label 节点文本关键字
     */
    const visible = (label: string) =>
      wrapper
        .findAll('.dt-node')
        .some((el) => el.text().includes(label) && el.isVisible())
    await vi.waitFor(() => expect(visible('共同内容')).toBe(true))
    expect(visible('其它详情')).toBe(true)
    expect(visible('本屏详情')).toBe(false)
    await wrapper.findAll('.dt-tabs__item')[0]?.trigger('click')
    expect(visible('共同内容')).toBe(true)
    await vi.waitFor(() => expect(visible('本屏详情')).toBe(true))
    expect(visible('其它详情')).toBe(false)
    expect(push).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
  }
})
