/**
 * @fileoverview 公开大屏跨屏跳转的路由拼接与自跳拦截验证。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { __resetConfigControls, __resetModules } from '@dt/modules'
import { __resetProviders } from '@dt/datasources'
import type { PublicDashboardPayload } from '@dt/contracts'

import { __resetDashboardBootstrap } from '@/bootstrap/dashboard'
import PublicDashboard from '@/pages/PublicDashboard/index.vue'

const TOKEN = 'tok-self' // 当前公开大屏访问票据
const push = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({
    params: { publicToken: TOKEN },
    path: `/public/${TOKEN}`,
  }),
  useRouter: () => ({ push }),
}))

vi.mock('@/composables/useRealtimeChannel', () => ({
  usePublicRealtimeChannel: () => ({
    isConnected: ref(true),
    connectionState: ref('open'),
    isRejected: ref(false),
    publicAbnormalCloses: ref(0),
    subscribe: vi.fn(() => () => undefined),
  }),
  useRealtimeChannel: () => ({
    isConnected: ref(true),
    connectionState: ref('open'),
    isRejected: ref(false),
    subscribe: vi.fn(() => () => undefined),
  }),
  closeRealtimeChannel: vi.fn(),
}))

const getPublicDashboard =
  vi.fn<
    (token: string, signal?: AbortSignal) => Promise<PublicDashboardPayload>
  >()

vi.mock('@/api/dashboardShare', () => ({
  getPublicDashboard: (token: string, signal?: AbortSignal) =>
    getPublicDashboard(token, signal),
}))

/**
 * 构造包含单条跳转规则的公开大屏载荷。
 * @param target 跳转目标的公开令牌。
 */
function payloadJumpingTo(target: string): PublicDashboardPayload {
  return {
    name: '总览屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    schemaVersion: 1,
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
    updatedAt: '2026-08-18T00:00:00Z',
    nodes: [
      {
        id: 'n-1',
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
        bindings: [],
      },
    ],
  }
}

beforeEach(() => {
  push.mockClear()
  __resetModules()
  __resetConfigControls()
  __resetProviders()
  __resetDashboardBootstrap()
})

/**
 * 挂载公开大屏并点击触发跳转的模块。
 * @param target 跳转目标的公开令牌。
 */
async function clickTheModule(target: string) {
  getPublicDashboard.mockResolvedValue(payloadJumpingTo(target))
  const wrapper = mount(PublicDashboard)
  await flushPromises()
  await vi.waitFor(() =>
    expect(wrapper.find('.dt-module--clickable').exists()).toBe(true),
  )
  await wrapper.find('.dt-module--clickable').trigger('click')
  return wrapper
}

/** 验证公开态跨屏跳转行为。 */
describe('公开态跨屏跳转', () => {
  /** 验证点击配置跳转规则的模块会导航到目标公开路由。 */
  it('点配了跳转规则的模块，跳到目标屏的公开路由', async () => {
    const wrapper = await clickTheModule('tok-other')

    expect(push).toHaveBeenCalledWith({
      name: 'public-dashboard',
      params: { publicToken: 'tok-other' },
    })
    wrapper.unmount()
  })

  /** 验证跳转目标为当前屏时不触发导航。 */
  it('目标就是当前这张屏时一次都不跳', async () => {
    const wrapper = await clickTheModule(TOKEN)

    expect(push).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证空目标跳转规则不触发导航。 */
  it('跳不到的规则服务端压根不下发，这里不必再判一次', async () => {
    const wrapper = await clickTheModule('')

    expect(push).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
